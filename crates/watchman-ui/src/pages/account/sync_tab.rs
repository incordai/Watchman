//! Settings › Account › Account tab:
//! - Browser-aware Incord Cloud OAuth Sign-in / Cancel / Sign-out
//! - Server-plan gated Incord Cloud Server & Flexible Local↔Cloud Sync `%`
//!   (Desktop runs 100% locally with zero cloud compute credits; sync to 100%
//!   before closing desktop to continue on mobile, and pull to 100% on open).

#![forbid(unsafe_code)]

use rune::{Color, El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{INCORD_CLOUD_GATEWAY, cloud_pricing_url};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_input, icon_button,
    info_tooltip, offline_badge, status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

/// Renders the Account & Cloud Sync settings tab with wrapped status and server banners.
/// Topic: account sync ui
pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let snap = &s.account.snapshot;
    let sync = snap.sync_status.as_ref();
    let linked = sync.is_some_and(|st| st.linked);
    let failing = sync
        .and_then(|st| st.health.as_ref())
        .is_some_and(|h| h.state == "failing");
    let busy = s.account.busy.as_deref();
    let signing_in = busy == Some("signin");
    let starting_sync = busy == Some("sync-start");
    let stopping_sync = busy == Some("sync-stop");
    let creating_box = busy == Some("cloud-box");

    // Server API verifies sign-in; Incord Cloud requires an active memory plan,
    // while a self-hosted ("own") server allows sync immediately once signed in (`AccountPage.tsx` 1:1).
    let is_own_server = snap.server.kind == "own";
    let has_active_plan = snap.cloud_signed_in
        && snap
            .cloud_overview
            .as_ref()
            .is_some_and(|ov| ov.has_memory_plan);
    let can_use_sync = snap.cloud_signed_in && (is_own_server || has_active_plan);

    // ── Card 1: Incord Account (Sign in / Cancel / Plan check) ──
    let account_header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("INCORD ACCOUNT")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Desktop works 100% locally without burning cloud credits. Sign in to verify your plan and enable desktop ↔ mobile cloud sync.",
                )),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children((!snap.engine_online && s.account.loaded).then(|| {
                    offline_badge(t, "acc-inmem-offline", "inmem :9180 offline")
                }))
                .child(icon_button(
                    t,
                    "acc-refresh-btn",
                    &ic::REFRESH,
                    "Refresh account, plan & sync status",
                    24.0,
                    s.account.loading,
                    false,
                    |s: &mut WatchmanState| s.refresh_account(),
                )),
        );

    let sign_in_row = if signing_in {
        row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .center_y()
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(text("Waiting for browser sign-in…").font(typo::label()).color(t.content))
                    .child(
                        text("Complete sign-in in your browser. Returning to Watchman or clicking Cancel snaps back immediately.")
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap(),
                    ),
            )
            .child(button(
                t,
                "acc-cloud-signin-cancel",
                "Cancel",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                Some("Cancel waiting for browser login"),
                |s: &mut WatchmanState| s.account_cancel_sign_in(),
            ))
    } else if !snap.cloud_signed_in {
        row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .center_y()
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(
                        row()
                            .center_y()
                            .gap(7.0)
                            .child(status_dot(t.content_faint, 7.0, None))
                            .child(text("Not signed in").font(typo::label()).color(t.content))
                            .child(badge(t, "Local mode", t.sage)),
                    )
                    .child(
                        text(if is_own_server {
                            format!(
                                "Sign in to your account on your own server ({}) to sync memory across devices. It opens in your browser.",
                                snap.server.gateway
                            )
                        } else {
                            format!(
                                "Running 100% locally (0 cloud credits used). Sign in to {} to verify your plan and unlock Incord Cloud sync.",
                                snap.server.gateway
                            )
                        })
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                    ),
            )
            .child(button(
                t,
                "acc-cloud-signin",
                "Sign in",
                ButtonKind::Primary,
                ButtonSize::Sm,
                None,
                None,
                Some("Sign in to your Incord account via browser OAuth"),
                |s: &mut WatchmanState| s.account_sign_in_cloud(),
            ))
    } else {
        let email_display = snap
            .cloud_overview
            .as_ref()
            .filter(|ov| !ov.email.is_empty())
            .map(|ov| format!("Signed in as {}", s.maybe_mask(&ov.email)))
            .unwrap_or_else(|| "Signed in".into());
        let plan_badge = if has_active_plan {
            let tier = snap
                .cloud_overview
                .as_ref()
                .map(|ov| ov.tier.as_str())
                .filter(|t| !t.is_empty())
                .unwrap_or("Cloud");
            badge(t, format!("{tier} · Active"), t.sage)
        } else if snap.cloud_overview.is_some() {
            badge(t, "No active cloud plan", t.skill)
        } else {
            badge(t, "Checking plan…", t.content_faint)
        };
        row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .center_y()
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(
                        row()
                            .center_y()
                            .gap(7.0)
                            .child(status_dot(t.sage, 7.0, None))
                            .child(text(email_display).font(typo::label()).color(t.content))
                            .child(plan_badge),
                    )
                    .child(
                        text(if has_active_plan {
                            "Plan verified via Incord server API. Incord Cloud sync is unlocked below."
                        } else if snap.cloud_overview.is_some() {
                            "Activate a cloud plan to unlock Incord Cloud server & desktop ↔ mobile sync. Desktop continues working locally at 0 cloud cost."
                        } else {
                            "Verifying your subscription with Incord server API…"
                        })
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                    ),
            )
            .child(button(
                t,
                "acc-cloud-signout",
                "Sign out",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.account_sign_out_cloud(),
            ))
    };

    let mut account_rows = col().w_full().child(sign_in_row);

    // If signed in on Incord Cloud but server API reports NO active plan -> show clean activation row
    if snap.cloud_signed_in && !is_own_server && !has_active_plan && snap.cloud_overview.is_some() {
        account_rows = account_rows.child(glass_divider(t)).child(
            row()
                .key("acc-plan-required-row")
                .w_full()
                .px(14.0)
                .py(12.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text("Incord Cloud plan required")
                                .font(typo::label())
                                .color(t.content),
                        )
                        .child(
                            text("Activate a plan on incord.ai to unlock Incord Cloud Server and 100% desktop ↔ mobile sync.")
                                .font(typo::small())
                                .color(t.content_faint)
                                .wrap(),
                        ),
                )
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(button(
                            t,
                            "acc-recheck-plan",
                            "Recheck plan",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::REFRESH),
                            None,
                            None,
                            |s: &mut WatchmanState| s.refresh_account(),
                        ))
                        .child(button(
                            t,
                            "acc-activate-plan",
                            "Activate plan",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            None,
                            None,
                            None,
                            |s: &mut WatchmanState| s.account_open_url(cloud_pricing_url()),
                        )),
                ),
        );
    }

    let account_card = col()
        .w_full()
        .gap(8.0)
        .child(account_header)
        .child(glass_card(t, account_rows));

    let mut root = col()
        .key("acc-tab-account-body")
        .w_full()
        .gap(16.0)
        .child(account_card);

    // ── Card 2: Incord Cloud Server & Flexible Local↔Cloud Sync % (when signed in + plan verified, or own server) ──
    if can_use_sync {
        let sync_pct = sync.map(|st| st.sync_percent).unwrap_or(0);
        let ready_for_work = sync.map(|st| st.ready_for_work()).unwrap_or(true);
        let bar_color = if failing {
            t.danger
        } else if linked && sync_pct >= 100 {
            t.sage
        } else {
            t.accent
        };

        // Cloud Server status row (`GET /me/cloud-box`)
        let box_state = snap
            .cloud_box
            .as_ref()
            .map(|b| b.state.as_str())
            .unwrap_or("none");
        let (box_dot, box_label, box_sub) = match box_state {
            "ready" => (
                t.sage,
                "Incord Cloud Server ready",
                "Ready to resume your synced sessions on mobile whenever desktop closes at 100%.",
            ),
            "creating" => (
                t.accent,
                "Provisioning Incord Cloud Server…",
                "Setting up your isolated cloud workspace for mobile continuation.",
            ),
            "failed" => (
                t.danger,
                "Cloud Server setup failed",
                "Click Retry setup to provision your Incord Cloud Server.",
            ),
            _ => (
                t.content_faint,
                "Incord Cloud Server not activated",
                "Activate your cloud server to continue desktop work seamlessly on mobile.",
            ),
        };

        let box_action = match box_state {
            "none" | "failed" => Some(button(
                t,
                "acc-activate-cloud-box",
                if creating_box {
                    "Activating…"
                } else if box_state == "failed" {
                    "Retry setup"
                } else {
                    "Activate Cloud Server"
                },
                ButtonKind::Primary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.account_provision_cloud_box(),
            )),
            "creating" => Some(badge(t, "Provisioning…", t.accent)),
            _ => Some(badge(t, "Active", t.sage)),
        };

        let cloud_box_row = row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .center_y()
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(
                        row()
                            .center_y()
                            .gap(7.0)
                            .child(status_dot(box_dot, 7.0, None))
                            .child(text(box_label).font(typo::label()).color(t.content)),
                    )
                    .child(text(box_sub).font(typo::small()).color(t.content_faint).wrap()),
            )
            .children(box_action);

        // Live Sync % Progress Bar + Desktop↔Mobile Handoff Gate
        let sync_headline = if !linked {
            "Desktop local mode · 0% cloud synced".to_string()
        } else if failing {
            format!("Cloud sync failing · {sync_pct}%")
        } else if sync_pct >= 100 {
            "100% synced · Ready for desktop & mobile handoff".to_string()
        } else {
            format!("Syncing with Incord Cloud · {sync_pct}% (wait for 100% before starting or closing)")
        };

        let fill_w = (460.0 * (sync_pct as f32 / 100.0)).max(if sync_pct > 0 { 4.0 } else { 0.0 });
        let sync_bar = row()
            .key("acc-sync-progress")
            .w(460.0)
            .h(6.0)
            .radius(3.0)
            .clip_rounded(3.0)
            .fill(t.content.alpha(0.12))
            .child(el().w(fill_w).h(6.0).radius(3.0).fill(bar_color));

        let sync_actions = if linked {
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "acc-sync-now",
                    if s.account.loading { "Syncing…" } else { "Sync now" },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH),
                    None,
                    Some("Verify 100% sync before closing desktop or starting work"),
                    |s: &mut WatchmanState| s.refresh_account(),
                ))
                .child(button(
                    t,
                    "acc-stop-sync",
                    if stopping_sync {
                        "Stopping…"
                    } else {
                        "Stop cloud sync"
                    },
                    ButtonKind::Danger,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |s: &mut WatchmanState| s.account.confirm_stop_sync = true,
                ))
        } else {
            row().center_y().child(button(
                t,
                "acc-start-sync",
                if starting_sync {
                    "Enabling…"
                } else {
                    "Enable cloud sync"
                },
                ButtonKind::Primary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.account_start_cloud_sync(),
            ))
        };

        let sync_block = col()
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(12.0)
                    .child(
                        row()
                            .center_y()
                            .gap(7.0)
                            .child(status_dot(bar_color, 7.0, None))
                            .child(text(sync_headline).font(typo::label()).color(t.content))
                            .child(badge(
                                t,
                                format!("{sync_pct}%"),
                                bar_color,
                            )),
                    )
                    .child(sync_actions),
            )
            .child(sync_bar)
            .child(
                text(if !ready_for_work {
                    "Sync in progress — wait until 100% so desktop has all mobile updates before starting work, and reaches 100% before closing desktop."
                } else {
                    "Flexible hybrid mode: working on desktop uses 0 cloud compute credits (local only). Sync to 100% before closing desktop to continue on mobile."
                })
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
            );

        root = root.child(
            col()
                .key("acc-cloud-server-card")
                .w_full()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(
                            text("INCORD CLOUD SERVER & SYNC")
                                .font(typo::section_title())
                                .color(t.content_faint),
                        )
                        .child(info_tooltip(
                            t,
                            "Unlocked by your active Incord plan. Desktop runs locally with zero cloud credits; sync reaches 100% before handoff to mobile and on desktop startup.",
                        )),
                )
                .child(glass_card(
                    t,
                    col()
                        .w_full()
                        .child(cloud_box_row)
                        .child(glass_divider(t))
                        .child(sync_block),
                )),
        );
    }

    // ── Card 3: Memory Server (`Incord Cloud` vs `My own server`, `AccountPage.tsx::MemoryServerCard`) ──
    let kind_own = s.account.server_kind_draft == "own";
    let mut srv_rows = col().w_full().child(
        row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(10.0)
            .child(mode_option(
                t,
                "acc-srv-incord",
                "Incord Cloud",
                &format!("Hosted by Incord ({INCORD_CLOUD_GATEWAY}). Needs a paid memory plan."),
                !kind_own,
                linked,
                |s: &mut WatchmanState| s.account_choose_memory_server("incord"),
            ))
            .child(mode_option(
                t,
                "acc-srv-own",
                "My own server",
                "A server you run from the Incord server code.",
                kind_own,
                linked,
                |s: &mut WatchmanState| s.account_choose_memory_server("own"),
            )),
    );
    if !kind_own {
        srv_rows = srv_rows.child(glass_divider(t)).child(
            row()
                .w_full()
                .px(14.0)
                .py(10.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(text("Memory plans").font(typo::label()).color(t.content))
                        .child(
                            text("Cloud sync on Incord Cloud is part of a paid memory plan.")
                                .font(typo::small())
                                .color(t.content_faint),
                        ),
                )
                .child(button(
                    t,
                    "acc-srv-see-plans",
                    "See plans",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |s: &mut WatchmanState| s.account_open_url(cloud_pricing_url()),
                )),
        );
    }
    if kind_own {
        srv_rows = srv_rows.child(glass_divider(t)).child(
            col()
                .w_full()
                .px(14.0)
                .py(12.0)
                .gap(8.0)
                .child(glass_input(
                    t,
                    kit,
                    "acc-srv-gw-in",
                    &s.account.server_gateway_input,
                    "Server address, e.g. https://memory.example.com",
                    None,
                    |s: &mut WatchmanState| &mut s.account.server_gateway_input,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "acc-srv-web-in",
                    &s.account.server_web_input,
                    "Its website, where the browser lands after sign-in (optional)",
                    None,
                    |s: &mut WatchmanState| &mut s.account.server_web_input,
                ))
                .child(row().w_full().justify_end().child(button(
                    t,
                    "acc-srv-save",
                    "Use this server",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |s: &mut WatchmanState| s.account_save_own_memory_server(),
                ))),
        );
    }
    if linked {
        srv_rows = srv_rows.child(glass_divider(t)).child(
            el().w_full().px(14.0).py(8.0).child(
                text("Stop cloud sync above to change the server.")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    // Wrap server error and confirmation lines inside vertical containers so long URLs never clip.
    } else if let Some(ref prob) = s.account.server_problem {
        srv_rows = srv_rows.child(glass_divider(t)).child(
            col().w_full().min_w(0.0).px(14.0).py(8.0).child(
                text(prob.clone())
                    .font(typo::small())
                    .color(t.danger)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    } else if s.account.server_saved {
        srv_rows = srv_rows.child(glass_divider(t)).child(
            col().w_full().min_w(0.0).px(14.0).py(8.0).child(
                text(format!(
                    "Using {}. Sign in above, then turn on cloud sync.",
                    snap.server.gateway
                ))
                .font(typo::small())
                .color(t.sage)
                .w_full()
                .min_w(0.0)
                .shrink()
                .wrap(),
            ),
        );
    }

    root = root.child(
        col()
            .key("acc-memory-server-card")
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(
                        text("MEMORY SERVER")
                            .font(typo::section_title())
                            .color(t.content_faint),
                    )
                    .child(info_tooltip(
                        t,
                        "Where cloud sync keeps a copy of this machine's memory for your other devices.",
                    )),
            )
            .child(glass_card(t, srv_rows)),
    );

    root
}

pub(super) fn mode_option(
    t: &WatchmanTheme,
    key: &'static str,
    title: &str,
    hint: &str,
    selected: bool,
    disabled: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    let mut card = col()
        .key(key)
        .role("radio")
        .label(title.to_string())
        .grow(1.0)
        .min_w(0.0)
        .padding(10.0)
        .gap(3.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if selected {
            t.accent.alpha(0.10)
        } else {
            Color::TRANSPARENT
        })
        .border(
            t.hair,
            if selected {
                t.accent.alpha(0.55)
            } else {
                t.stroke
            },
        )
        .child(
            text(title.to_string())
                .font(typo::label())
                .color(if disabled { t.content_muted } else { t.content }),
        )
        .child(
            text(hint.to_string())
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    if !disabled {
        card = card.hover(t.selection_subtle).on_press(on_press);
    }
    card
}
