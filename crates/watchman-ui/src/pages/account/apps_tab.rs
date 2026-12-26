//! Settings › Account › Apps tab: Manthan API Keys CRUD (create, one-time copy secret,
//! list, revoke) + MCP Connector URL for external AI apps.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::mcp_connector_url;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_input, info_tooltip,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let snap = &s.account.snapshot;
    let keys_list = snap.cloud_keys.as_ref();
    let busy = s.account.busy.is_some();

    // ── Card 1: Manthan API Key ──
    let mut keys_inner = col().w_full().padding(14.0).gap(10.0);

    if !snap.cloud_signed_in {
        keys_inner = keys_inner.child(
            text("Sign in to your Incord account on the Account tab to create and manage Manthan API keys.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    } else {
        // Create key row
        let limit_reached = keys_list
            .and_then(|l| l.max.map(|m| l.active_count >= m))
            .unwrap_or(false);
        keys_inner = keys_inner.child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(el().grow(1.0).min_w(180.0).child(glass_input(
                    t,
                    kit,
                    "acc-new-key-input",
                    &s.account.new_key_name,
                    "Key name (e.g. CLI script, CI bot)",
                    None,
                    |s: &mut WatchmanState| &mut s.account.new_key_name,
                )))
                .child(button(
                    t,
                    "acc-create-key-btn",
                    if busy {
                        "Creating…"
                    } else if limit_reached {
                        "Limit reached"
                    } else {
                        "Create key"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    move |s: &mut WatchmanState| {
                        if !limit_reached && s.account.busy.is_none() {
                            s.account_create_cloud_key();
                        }
                    },
                )),
        );

        // One-time newly created secret reveal box
        if let Some(created) = s.account.created_key.as_ref() {
            let sec_copy = created.secret.clone();
            keys_inner = keys_inner.child(
                col()
                    .w_full()
                    .padding(10.0)
                    .gap(6.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.sage.alpha(0.08))
                    .border(t.hair, t.sage.alpha(0.35))
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .child(
                                text(format!("New key \"{}\" — copy now (shown once)", created.name))
                                    .font(typo::small())
                                    .color(t.sage),
                            )
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(button(
                                        t,
                                        "acc-copy-new-key",
                                        "Copy secret",
                                        ButtonKind::Secondary,
                                        ButtonSize::Sm,
                                        Some(&ic::COPY),
                                        None,
                                        None,
                                        move |s: &mut WatchmanState| {
                                            s.account_copy_text(sec_copy.clone(), "API key");
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        "acc-dismiss-new-key",
                                        "Done",
                                        ButtonKind::Secondary,
                                        ButtonSize::Sm,
                                        None,
                                        None,
                                        None,
                                        |s: &mut WatchmanState| s.account.created_key = None,
                                    )),
                            ),
                    )
                    .child(
                        text(created.secret.clone())
                            .font(typo::mono())
                            .color(t.content)
                            .wrap(),
                    ),
            );
        }

        // Existing active keys list (`CloudAccount.tsx::ApiKeyListRows`)
        if let Some(list) = keys_list {
            let active_keys: Vec<_> = list.keys.iter().filter(|k| k.is_active).collect();
            if active_keys.is_empty() {
                keys_inner = keys_inner.child(
                    text("No API keys yet.")
                        .font(typo::small())
                        .color(t.content_faint),
                );
            } else {
                let mut rows = col().w_full().gap(6.0);
                for key in active_keys {
                    let kid = key.id.clone();
                    let kname = if key.name.is_empty() {
                        key.id.clone()
                    } else {
                        key.name.clone()
                    };
                    let fmt_day = |secs: i64| -> String {
                        let days = secs.div_euclid(86_400);
                        let z = days + 719_468;
                        let era = z.div_euclid(146_097);
                        let doe = (z - era * 146_097) as u64;
                        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
                        let y = yoe as i64 + era * 400;
                        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
                        let mp = (5 * doy + 2) / 153;
                        let d = doy - (153 * mp + 2) / 5 + 1;
                        let m = if mp < 10 { mp + 3 } else { mp - 9 };
                        let yr = if m <= 2 { y + 1 } else { y };
                        format!("{yr:04}-{m:02}-{d:02}")
                    };
                    let mut meta_parts = Vec::new();
                    if let Some(c) = key.created_at
                        && c > 0
                    {
                        meta_parts.push(format!("Created {}", fmt_day(c)));
                    }
                    if let Some(u) = key.last_used_at
                        && u > 0
                    {
                        meta_parts.push(format!("last used {}", fmt_day(u)));
                    } else {
                        meta_parts.push("never used".into());
                    }
                    let meta_line = meta_parts.join(" · ");
                    rows = rows.child(
                        row()
                            .key(format!("cloud-key-{}", key.id))
                            .w_full()
                            .px(10.0)
                            .py(8.0)
                            .radius(dim::RADIUS_CHIP)
                            .fill(t.content.alpha(0.03))
                            .border(t.hair, t.stroke)
                            .center_y()
                            .justify_between()
                            .gap(10.0)
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(2.0)
                                    .child(
                                        row()
                                            .center_y()
                                            .gap(7.0)
                                            .child(
                                                text(s.maybe_mask(&kname))
                                                    .font(typo::label())
                                                    .color(t.content),
                                            )
                                            .child(badge(t, "Active", t.sage)),
                                    )
                                    .child(
                                        text(meta_line)
                                            .font(typo::small())
                                            .color(t.content_faint),
                                    ),
                            )
                            .child(button(
                                t,
                                format!("revoke-key-{}", key.id),
                                "Revoke",
                                ButtonKind::Danger,
                                ButtonSize::Sm,
                                None,
                                None,
                                None,
                                move |s: &mut WatchmanState| {
                                    s.account.confirm_revoke_key =
                                        Some((kid.clone(), kname.clone()));
                                },
                            )),
                    );
                }
                keys_inner = keys_inner.child(glass_divider(t)).child(rows);
            }
        }
    }

    let keys_cap = keys_list
        .and_then(|l| l.max.map(|m| format!("{} of {m} active", l.active_count)))
        .unwrap_or_default();

    let keys_card = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(
                            text("MANTHAN API KEY")
                                .font(typo::section_title())
                                .color(t.content_faint),
                        )
                        .child(info_tooltip(
                            t,
                            "Create a Manthan key so your own code and tools can call Incord's smart model API as your account.",
                        )),
                )
                .children((!keys_cap.is_empty()).then(|| {
                    text(keys_cap).font(typo::small()).color(t.content_faint)
                })),
        )
        .child(glass_card(t, keys_inner));

    // ── Card 2: Connect other AI apps (dynamic MCP URL) ──
    let mcp_url = mcp_connector_url();
    let mcp_copy = mcp_url.clone();
    let mcp_card = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("CONNECT OTHER AI APPS (MCP)")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Add your local Incord memory to another AI app as an OAuth MCP connector — no key to paste.",
                )),
        )
        .child(glass_card(
            t,
            col()
                .w_full()
                .padding(14.0)
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .px(10.0)
                        .py(8.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(t.content.alpha(0.04))
                        .border(t.hair, t.stroke)
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(1.0)
                                .child(
                                    text("Connector URL")
                                        .font(typo::small())
                                        .color(t.content_faint),
                                )
                                .child(
                                    text(mcp_url)
                                        .font(typo::mono())
                                        .color(t.content)
                                        .truncate(),
                                ),
                        )
                        .child(button(
                            t,
                            "acc-copy-mcp-url",
                            "Copy URL",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::COPY),
                            None,
                            None,
                            move |s: &mut WatchmanState| {
                                s.account_copy_text(mcp_copy.clone(), "MCP connector URL");
                            },
                        )),
                )
                .child(
                    text(
                        "1. Open the other app's connector settings and add a custom MCP connector.\n2. Paste the local URL above (resolves only on this machine).\n3. Approve on the Incord consent screen.",
                    )
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                ),
        ));

    col()
        .key("acc-tab-apps-body")
        .w_full()
        .gap(16.0)
        .child(keys_card)
        .child(mcp_card)
}
