//! Settings › Profile › Payments (`CryptoPaymentsCard.tsx` + Local Payment Cards & Links).
//!
//! 1. **Crypto (Web3)** — Non-custodial BNB, ETH, Polygon, Base wallets (`GET/PUT/POST/DELETE /memory/privacy/crypto*`)
//!    + WalletConnect v2 Project ID + Auto-push to phone + Prepared payment approvals queue with EIP-681 GPU QR code.
//! 2. **Payment Cards & Payment Links** — Local-only encrypted cards & Stripe/PayPal/UPI links stored in
//!    Inmem's Privacy Vault (`POST/DELETE /memory/privacy/vault`), masked as `{{CARD_...}}` from cloud AI
//!    with Owner Approval Card gating.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    CRYPTO_CHAINS, MOBILE_WALLET_APPS, crypto_chain_spec, short_hex_address,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, checkbox_row, chip_button, dropdown,
    form_surface, glass_card, glass_divider, glass_icon, glass_input, icon_button, segment_button,
    segmented_tray, settings_group, settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::WatchmanState;

fn chain_icon_and_color(chain_id: &str) -> (&'static Icon, Color) {
    match chain_id.to_lowercase().as_str() {
        "bnb" => (&ic::CHAIN_BNB, srgb(240, 185, 11)),
        "eth" => (&ic::CHAIN_ETH, srgb(98, 126, 234)),
        "polygon" => (&ic::CHAIN_POLYGON, srgb(130, 71, 229)),
        _ => (&ic::CHAIN_BASE, srgb(0, 82, 255)),
    }
}

fn wallet_app_icon_and_color(app: &str) -> (&'static Icon, Color) {
    match app.to_lowercase().as_str() {
        "trust" => (&ic::WALLET_TRUST, srgb(51, 117, 187)),
        "metamask" => (&ic::WALLET_METAMASK, srgb(226, 118, 27)),
        _ => (&ic::WALLET_CONNECT, srgb(59, 153, 252)),
    }
}

fn status_badge_meta(status: &str, t: &WatchmanTheme) -> (&'static str, Color) {
    match status {
        "pending_wallet_approval" => ("Awaiting mobile wallet", t.skill),
        "pushed_to_wallet" => ("Push sent to phone", t.accent),
        "submitted" => ("Signed & sent", t.sage),
        "rejected" => ("Rejected in wallet", t.danger),
        "failed" => ("Failed", t.danger),
        _ => ("Cancelled", t.content_faint),
    }
}

/// Pure-Rust GPU ISO/IEC 18004 QR matrix for scannable EIP-681 payment URIs.
fn eip681_qr_canvas(payload: &str, t: &WatchmanTheme) -> El {
    crate::pages::settings_phones::qr_matrix_canvas_sized("eip681-qr-canvas", payload, 148.0, t)
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let mut root = col().w_full().gap(16.0);

    if let Some(ref err) = s.profile.crypto_error {
        root = root.child(
            row()
                .w_full()
                .px(12.0)
                .py(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.danger.alpha(0.12))
                .border(t.hair, t.danger.alpha(0.35))
                .child(text(err.clone()).font(typo::small()).color(t.danger).wrap()),
        );
    }
    if let Some(ref msg) = s.profile.crypto_notice {
        root = root.child(
            row()
                .w_full()
                .px(12.0)
                .py(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.sage.alpha(0.12))
                .border(t.hair, t.sage.alpha(0.35))
                .child(text(msg.clone()).font(typo::small()).color(t.sage).wrap()),
        );
    }

    // ── SECTION 1: SAVED PAYMENT CARDS & PAYMENT LINKS (LOCAL PRIVACY VAULT) ──
    let saved_cards: Vec<_> = s
        .profile
        .privacy
        .as_ref()
        .map(|p| {
            p.vault_catalog
                .iter()
                .filter(|item| {
                    item.category == "payment_card" || item.category == "payment_link"
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut cards_body = col().w_full().gap(10.0);
    if !saved_cards.is_empty() {
        let mut list = col().w_full();
        for (idx, item) in saved_cards.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let item_id = item.id.clone();
            let is_card = item.category == "payment_card";
            list = list.child(
                row()
                    .key(format!("pay-card-{}", item.id))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(8.0)
                            .child(glass_icon(
                                t,
                                if is_card {
                                    &ic::CREDIT_CARD
                                } else {
                                    &ic::EXTERNAL_LINK
                                },
                                15.0,
                                t.accent,
                            ))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(2.0)
                                    .child(
                                        row()
                                            .center_y()
                                            .gap(6.0)
                                            .child(
                                                text(s.maybe_mask(&item.label))
                                                    .font(typo::body_medium())
                                                    .color(t.content),
                                            )
                                            .child(badge(t, item.token.clone(), t.accent))
                                            .children(item.requires_owner_approval.then(|| {
                                                badge(t, "Owner approval", t.skill)
                                            })),
                                    )
                                    .child(
                                        text(if s.mask_emails {
                                            "AI sees: •••••• (••••)".to_string()
                                        } else {
                                            format!(
                                                "AI sees: {} ({})",
                                                item.label, item.masked_preview
                                            )
                                        })
                                        .font(typo::mono())
                                        .color(t.content_muted)
                                        .truncate(),
                                    ),
                            ),
                    )
                    .child(icon_button(
                        t,
                        format!("pay-card-del-{}", item.id),
                        &ic::TRASH2,
                        "Remove payment method",
                        26.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.remove_vault_item_action(item_id.clone()),
                    )),
            );
        }
        cards_body = cards_body.child(glass_card(t, list));
    }

    let is_card_kind = s.profile.card_kind == "payment_card";
    cards_body = cards_body.child(
        col()
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text("Add local payment card or payment link (cloud AI never sees real card numbers)")
                            .font(typo::small())
                            .color(t.content_muted),
                    )
                    .child(segmented_tray(
                        t,
                        vec![
                            segment_button(
                                t,
                                "pay-kind-card",
                                "Payment Card",
                                is_card_kind,
                                |st: &mut WatchmanState, _| {
                                    st.profile.card_kind = "payment_card".into();
                                },
                            ),
                            segment_button(
                                t,
                                "pay-kind-link",
                                "Payment Link",
                                !is_card_kind,
                                |st: &mut WatchmanState, _| {
                                    st.profile.card_kind = "payment_link".into();
                                },
                            ),
                        ],
                    )),
            )
            .child(
                row()
                    .w_full()
                    .gap(10.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "pay-card-label-in",
                        &s.profile.card_label_input,
                        if is_card_kind {
                            "Safe label (e.g. Personal Visa)"
                        } else {
                            "Safe label (e.g. Stripe / PayPal / UPI)"
                        },
                        Some(&ic::CREDIT_CARD),
                        |st: &mut WatchmanState| &mut st.profile.card_label_input,
                    )))
                    .child(el().grow(1.2).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "pay-card-value-in",
                        &s.profile.card_value_input,
                        if is_card_kind {
                            "Card number | MM/YY | CVV (stays local only)"
                        } else {
                            "https://buy.stripe.com/... or UPI ID (local only)"
                        },
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.profile.card_value_input,
                    )))
                    .child(el().w(165.0).child(glass_input(
                        t,
                        kit,
                        "pay-card-token-in",
                        &s.profile.card_token_input,
                        "Token (optional)",
                        None,
                        |st: &mut WatchmanState| &mut st.profile.card_token_input,
                    ))),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(checkbox_row(
                        t,
                        "pay-card-approval-cb",
                        "Require Owner Approval Card before local unlock/autofill",
                        s.profile.card_require_approval,
                        |st: &mut WatchmanState| {
                            st.profile.card_require_approval = !st.profile.card_require_approval;
                        },
                    ))
                    .child(button(
                        t,
                        "pay-card-add-btn",
                        if is_card_kind {
                            "Save Card Locally"
                        } else {
                            "Save Link Locally"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("Store locally in encrypted Privacy Vault (POST /memory/privacy/vault)"),
                        |st: &mut WatchmanState| st.add_payment_card_action(),
                    )),
            ),
    );

    root = root.child(form_surface(
        t,
        Some("Payment Cards & Links (Local-Only Vault)"),
        cards_body,
    ));

    // ── SECTION 2: CRYPTO PAYMENTS (WEB3 + WALLETCONNECT V2) ──
    let auto_push = s
        .profile
        .crypto
        .as_ref()
        .is_some_and(|c| c.auto_push_to_mobile);

    let wc_config_group = settings_group(
        t,
        Some("Crypto Payments (Web3 · Non-Custodial)"),
        vec![
            settings_row(
                t,
                "Auto-push to mobile wallet",
                Some("When AI prepares a BNB, ETH, Polygon, or Base transaction, push the approval straight to Trust Wallet or MetaMask. Private keys never leave your phone."),
                toggle(
                    t,
                    "crypto-auto-push-sw",
                    "Auto-push to mobile wallet",
                    auto_push,
                    |st: &mut WatchmanState, _| st.toggle_crypto_auto_push_action(),
                ),
            ),
            settings_row(
                t,
                "WalletConnect v2 Project ID",
                Some("Free Reown / WalletConnect Project ID (cloud.reown.com) for native phone push approvals."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(el().w(260.0).child(glass_input(
                        t,
                        kit,
                        "crypto-wc-pid-in",
                        &s.profile.wc_project_id_input,
                        "WalletConnect Project ID",
                        Some(&ic::WALLET_CONNECT),
                        |st: &mut WatchmanState| &mut st.profile.wc_project_id_input,
                    )))
                    .child(button(
                        t,
                        "crypto-wc-save-btn",
                        "Save ID",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        Some("Save WalletConnect Project ID locally (PUT /memory/privacy/crypto/config)"),
                        |st: &mut WatchmanState| st.save_wc_project_id_action(),
                    )),
            ),
        ],
    );
    root = root.child(wc_config_group);

    // Saved Web3 Wallets + Add Wallet form
    let wallets = s
        .profile
        .crypto
        .as_ref()
        .map(|c| c.wallets.as_slice())
        .unwrap_or(&[]);

    let mut wallets_col = col().w_full().gap(10.0);

    if !wallets.is_empty() {
        let mut wlist = col().w_full();
        for (idx, w) in wallets.iter().enumerate() {
            if idx > 0 {
                wlist = wlist.child(glass_divider(t));
            }
            let wid = w.id.clone();
            let (app_ic, app_col) = wallet_app_icon_and_color(&w.wallet_app);
            let shown_addr = if s.mask_emails {
                "0x••••…••••".to_string()
            } else {
                short_hex_address(&w.address)
            };

            let mut chain_badges = row().w_full().min_w(0.0).flex_wrap().center_y().gap(6.0);
            for cid in &w.chains {
                let (cic, ccol) = chain_icon_and_color(cid);
                let spec = crypto_chain_spec(cid);
                chain_badges = chain_badges.child(
                    row()
                        .center_y()
                        .gap(3.0)
                        .child(glass_icon(t, cic, 12.0, ccol))
                        .child(
                            text(spec.short_label)
                                .font(typo::badge())
                                .color(t.content_secondary),
                        ),
                );
            }

            wlist = wlist.child(
                row()
                    .key(format!("crypto-wallet-{}", w.id))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(glass_icon(t, app_ic, 14.0, app_col))
                                    .child(
                                        text(s.maybe_mask(&w.label))
                                            .font(typo::body_medium())
                                            .color(t.content),
                                    )
                                    .child(badge(t, w.token.clone(), t.accent))
                                    .children(w.is_default.then(|| badge(t, "Default", t.content_muted)))
                                    .child(badge(
                                        t,
                                        if w.wc_topic.is_some() {
                                            "Push paired"
                                        } else {
                                            "QR / EIP-681"
                                        },
                                        if w.wc_topic.is_some() {
                                            t.sage
                                        } else {
                                            t.content_faint
                                        },
                                    )),
                            )
                            .child(
                                row()
                                    .center_y()
                                    .gap(8.0)
                                    .child(
                                        text(shown_addr)
                                            .font(typo::mono())
                                            .color(t.content_muted),
                                    )
                                    .child(chain_badges),
                            ),
                    )
                    .child(icon_button(
                        t,
                        format!("crypto-wallet-del-{}", w.id),
                        &ic::TRASH2,
                        "Remove wallet",
                        26.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.remove_crypto_wallet_action(wid.clone()),
                    )),
            );
        }
        wallets_col = wallets_col.child(glass_card(t, wlist));
    }

    let wallet_app_opts: Vec<DropdownOption> = MOBILE_WALLET_APPS
        .iter()
        .map(|(id, lbl)| DropdownOption::simple(*id, *lbl))
        .collect();
    let cur_app_label = MOBILE_WALLET_APPS
        .iter()
        .find(|(id, _)| *id == s.profile.wallet_app)
        .map(|(_, l)| *l)
        .unwrap_or("Trust Wallet");

    let app_dd = dropdown(
        "crypto-wallet-app",
        t,
        kit,
        overlays,
        s.profile.wallet_app_dd_open,
        Placement::BottomStart,
        190.0,
        None,
        cur_app_label,
        None,
        false,
        Some("Mobile wallet app"),
        &wallet_app_opts,
        &s.profile.wallet_app,
        None,
        |st: &mut WatchmanState| st.profile.wallet_app_dd_open = !st.profile.wallet_app_dd_open,
        |st: &mut WatchmanState| st.profile.wallet_app_dd_open = false,
        |st: &mut WatchmanState, id| {
            st.profile.wallet_app = id;
            st.profile.wallet_app_dd_open = false;
        },
    );

    let mut chain_chips = row().w_full().min_w(0.0).flex_wrap().center_y().gap(6.0);
    for c in CRYPTO_CHAINS {
        let active = s.profile.wallet_chains.iter().any(|x| x == c.id);
        let (cic, _) = chain_icon_and_color(c.id);
        let cid = c.id;
        chain_chips = chain_chips.child(chip_button(
            t,
            format!("crypto-chain-{cid}"),
            c.short_label,
            Some(cic),
            active,
            format!("Toggle {} network", c.name),
            move |st: &mut WatchmanState| st.toggle_wallet_chain(cid),
        ));
    }

    wallets_col = wallets_col.child(
        col()
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .gap(10.0)
                    .center_y()
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "crypto-wallet-label-in",
                        &s.profile.wallet_label_input,
                        "Wallet label (e.g. My Trust Wallet)",
                        None,
                        |st: &mut WatchmanState| &mut st.profile.wallet_label_input,
                    )))
                    .child(app_dd),
            )
            .child(glass_input(
                t,
                kit,
                "crypto-wallet-addr-in",
                &s.profile.wallet_address_input,
                "Public Web3 address (0x… — never paste a seed phrase or private key)",
                None,
                |st: &mut WatchmanState| &mut st.profile.wallet_address_input,
            ))
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(chain_chips)
                    .child(button(
                        t,
                        "crypto-wallet-add-btn",
                        "Add Web3 Wallet",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("Save public 0x address locally (masked as {{CRYPTO_WALLET_1}} from cloud AI)"),
                        |st: &mut WatchmanState| st.add_crypto_wallet_action(),
                    )),
            ),
    );

    root = root.child(form_surface(
        t,
        Some("Your Web3 Addresses (BNB · ETH · Polygon · Base)"),
        wallets_col,
    ));

    // ── SECTION 3: PREPARED CRYPTO PAYMENTS QUEUE ──
    let requests = s
        .profile
        .crypto
        .as_ref()
        .map(|c| c.requests.as_slice())
        .unwrap_or(&[]);

    let mut queue_col = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                text("AI prepares unsigned transfers; you review and sign on your phone.")
                    .font(typo::small())
                    .color(t.content_muted),
            )
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(button(
                        t,
                        "crypto-refresh-requests-btn",
                        "Refresh Queue",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH_CW),
                        None,
                        Some("GET /memory/privacy/crypto/requests"),
                        |st: &mut WatchmanState| st.refresh_crypto_signing_requests_action(),
                    ))
                    .children((!wallets.is_empty()).then(|| {
                        button(
                            t,
                            "crypto-test-toggle-btn",
                            if s.profile.show_test_prepare {
                                "Close test"
                            } else {
                                "Prepare test tx"
                            },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.profile.show_test_prepare = !st.profile.show_test_prepare;
                            },
                        )
                    })),
            ),
    );

    if s.profile.show_test_prepare {
        let cur_chain = crypto_chain_spec(&s.profile.test_chain);
        let chain_opts: Vec<DropdownOption> = CRYPTO_CHAINS
            .iter()
            .map(|c| DropdownOption::simple(c.id, c.name))
            .collect();
        let asset_opts: Vec<DropdownOption> = cur_chain
            .popular_assets
            .iter()
            .map(|a| DropdownOption::simple(*a, *a))
            .collect();

        queue_col = queue_col.child(
            col()
                .w_full()
                .padding(10.0)
                .gap(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(dropdown(
                            "crypto-test-chain",
                            t,
                            kit,
                            overlays,
                            s.profile.test_chain_dd_open,
                            Placement::BottomStart,
                            180.0,
                            None,
                            cur_chain.name,
                            None,
                            false,
                            Some("Network"),
                            &chain_opts,
                            cur_chain.id,
                            None,
                            |st: &mut WatchmanState| {
                                st.profile.test_chain_dd_open = !st.profile.test_chain_dd_open;
                            },
                            |st: &mut WatchmanState| st.profile.test_chain_dd_open = false,
                            |st: &mut WatchmanState, id| st.set_test_crypto_chain(id),
                        ))
                        .child(dropdown(
                            "crypto-test-asset",
                            t,
                            kit,
                            overlays,
                            s.profile.test_asset_dd_open,
                            Placement::BottomStart,
                            120.0,
                            None,
                            s.profile.test_asset.clone(),
                            None,
                            false,
                            Some("Asset"),
                            &asset_opts,
                            &s.profile.test_asset,
                            None,
                            |st: &mut WatchmanState| {
                                st.profile.test_asset_dd_open = !st.profile.test_asset_dd_open;
                            },
                            |st: &mut WatchmanState| st.profile.test_asset_dd_open = false,
                            |st: &mut WatchmanState, id| {
                                st.profile.test_asset = id;
                                st.profile.test_asset_dd_open = false;
                            },
                        ))
                        .child(el().w(110.0).child(glass_input(
                            t,
                            kit,
                            "crypto-test-amt-in",
                            &s.profile.test_amount_input,
                            "0.001",
                            None,
                            |st: &mut WatchmanState| &mut st.profile.test_amount_input,
                        ))),
                )
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(el().grow(1.4).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "crypto-test-to-in",
                            &s.profile.test_to_input,
                            "Recipient 0x address",
                            None,
                            |st: &mut WatchmanState| &mut st.profile.test_to_input,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "crypto-test-reason-in",
                            &s.profile.test_reason_input,
                            "Reason",
                            None,
                            |st: &mut WatchmanState| &mut st.profile.test_reason_input,
                        )))
                        .child(button(
                            t,
                            "crypto-test-submit-btn",
                            "Prepare",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.prepare_test_crypto_tx_action(),
                        )),
                ),
        );
    }

    if requests.is_empty() {
        queue_col = queue_col.child(
            text("No prepared crypto payments yet.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        let mut rlist = col().w_full();
        for (idx, req) in requests.iter().take(8).enumerate() {
            if idx > 0 {
                rlist = rlist.child(glass_divider(t));
            }
            let (cic, ccol) = chain_icon_and_color(&req.chain);
            let meta = crypto_chain_spec(&req.chain);
            let (st_txt, st_col) = status_badge_meta(&req.status, t);
            let open_qr = s.profile.qr_request_id.as_deref() == Some(req.id.as_str());
            let actionable = req.status == "pending_wallet_approval" || req.status == "failed";
            let rid_qr = req.id.clone();
            let rid_cancel = req.id.clone();

            let mut card = col()
                .key(format!("crypto-req-{}", req.id))
                .w_full()
                .px(12.0)
                .py(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(glass_icon(t, cic, 15.0, ccol))
                                .child(
                                    text(format!("{} {}", req.amount, req.asset))
                                        .font(typo::body_medium())
                                        .color(t.content),
                                )
                                .child(
                                    text(format!("on {}", meta.name))
                                        .font(typo::small())
                                        .color(t.content_muted),
                                )
                                .child(badge(t, st_txt, st_col)),
                        )
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(button(
                                    t,
                                    format!("crypto-req-qr-{}", req.id),
                                    if open_qr { "Hide QR" } else { "QR / Pay URI" },
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        if st.profile.qr_request_id.as_deref()
                                            == Some(rid_qr.as_str())
                                        {
                                            st.profile.qr_request_id = None;
                                        } else {
                                            st.profile.qr_request_id = Some(rid_qr.clone());
                                        }
                                    },
                                ))
                                .children(actionable.then(|| {
                                    button(
                                        t,
                                        format!("crypto-req-cancel-{}", req.id),
                                        "Cancel",
                                        ButtonKind::Ghost,
                                        ButtonSize::Xs,
                                        None,
                                        None,
                                        None,
                                        move |st: &mut WatchmanState| {
                                            st.cancel_crypto_request_action(rid_cancel.clone());
                                        },
                                    )
                                })),
                        ),
                )
                .child(
                    text(format!(
                        "To {}{}{}",
                        if s.mask_emails {
                            "0x••••…••••".to_string()
                        } else {
                            short_hex_address(&req.to_address)
                        },
                        if req.merchant.is_empty() {
                            String::new()
                        } else {
                            format!(" · {}", s.maybe_mask(&req.merchant))
                        },
                        if req.reason.is_empty() {
                            String::new()
                        } else {
                            format!(" — {}", req.reason)
                        }
                    ))
                    .font(typo::small())
                    .color(t.content_secondary),
                );

            if open_qr && !req.eip681_uri.is_empty() {
                let uri_open = req.eip681_uri.clone();
                card = card.child(
                    row()
                        .w_full()
                        .pt(6.0)
                        .center_y()
                        .gap(12.0)
                        .child(eip681_qr_canvas(&req.eip681_uri, t))
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(6.0)
                                .child(
                                    text("Scan with Trust Wallet or MetaMask")
                                        .font(typo::label())
                                        .color(t.content),
                                )
                                .child(
                                    text(req.eip681_uri.clone())
                                        .font(typo::mono())
                                        .color(t.content_muted)
                                        .wrap(),
                                )
                                .child(button(
                                    t,
                                    format!("crypto-req-open-{}", req.id),
                                    "Open Wallet Link",
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    Some(&ic::EXTERNAL_LINK),
                                    None,
                                    None,
                                    move |_st: &mut WatchmanState| {
                                        let _ = watchman_engine::open_external_url(&uri_open);
                                    },
                                )),
                        ),
                );
            }
            rlist = rlist.child(card);
        }
        queue_col = queue_col.child(glass_card(t, rlist));
    }

    root.child(form_surface(t, Some("Prepared Crypto Payments"), queue_col))
}
