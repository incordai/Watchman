//! Settings › Profile › Privacy (`PrivacyVaultPanel.tsx` 1:1 pure-Rust GPU port).
//!
//! Cloud AI NEVER sees your real personal information:
//! 1. Master Cloud Privacy & Contacts Protection switches (`PUT /memory/privacy/settings`)
//! 2. Live side-by-side comparison: "Stored Locally on Your Device" vs "Exact Text Sent to Cloud AI"
//! 3. Field-level protection chips (`name`, `place`, `country`, `dob`, `email`, `phone`, `contacts`, `job`)
//! 4. Live two-way verifier:
//!    - **Preview AI View** (`POST /memory/privacy/tokenize`) — shows exact `{{TOKEN}}` text sent to cloud
//!    - **Restore Locally** (`POST /memory/privacy/detokenize`) — proves tokens resolve back ONLY on-device
//! 5. Local-Only Personal Vault CRUD (`POST/DELETE /memory/privacy/vault`) for Payment Cards, Links,
//!    Addresses, Gov IDs, Business/Bank, Trusted Contacts, Medical, Booking Preferences, and Custom facts.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{PROTECTED_FIELD_CHOICES, VAULT_CATEGORIES, vault_category_spec};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, checkbox_row, chip_button, dropdown,
    form_surface, glass_card, glass_divider, glass_icon, glass_input, icon_button, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let pv = s.profile.privacy.as_ref();
    let protect_profile = pv.is_some_and(|p| p.protect_profile_from_cloud);
    let protect_contacts = pv.is_some_and(|p| p.protect_contacts_from_cloud);
    let shielded_count = pv.map(|p| p.active_tokens.len()).unwrap_or(0);

    // 1. Master Cloud Privacy switches
    let policy_group = settings_group(
        t,
        Some("Privacy Shield (Cloud AI Never Sees Real Info)"),
        vec![
            settings_row(
                t,
                "Shield profile from cloud AI",
                Some("Replaces your real name, city, country, DOB, cards & secrets with local {{TOKEN}} placeholders before any cloud AI call, and swaps them back strictly on your local device."),
                toggle(
                    t,
                    "privacy-master-sw",
                    "Shield profile from cloud AI",
                    protect_profile,
                    |st: &mut WatchmanState, _| st.toggle_privacy_master_action(),
                ),
            ),
            settings_row(
                t,
                "Shield contacts from cloud AI",
                Some("Masks contact names, phone numbers, and emails from WhatsApp/Email/X before cloud prompts."),
                toggle(
                    t,
                    "privacy-contacts-sw",
                    "Shield contacts from cloud AI",
                    protect_contacts,
                    |st: &mut WatchmanState, _| st.toggle_privacy_contacts_action(),
                ),
            ),
        ],
    );

    // 2. Side-by-side comparison: Local Device vs Exact Text Sent to Cloud AI
    let local_text = pv
        .map(|p| p.local_profile_line.as_str())
        .filter(|l| !l.is_empty())
        .unwrap_or("No profile saved yet — fill out the About tab.");
    let ai_text = pv
        .map(|p| {
            if !p.ai_system_block.is_empty() {
                p.ai_system_block.as_str()
            } else {
                p.ai_sees_line.as_str()
            }
        })
        .filter(|l| !l.is_empty())
        .unwrap_or("Nothing sent yet.");

    let local_box = col()
        .grow(1.0)
        .min_w(0.0)
        .padding(12.0)
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.selection_subtle)
        .border(t.hair, t.stroke)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(5.0)
                        .child(glass_icon(t, &ic::LOCK, 13.0, t.content_muted))
                        .child(
                            text("Stored Locally on Your Device")
                                .font(typo::label())
                                .color(t.content_secondary),
                        ),
                )
                .child(badge(t, "Private", t.content_muted)),
        )
        .child(
            text(if s.mask_emails {
                "••••••••••••••••••••••••"
            } else {
                local_text
            })
            .font(typo::mono())
            .color(t.content)
            .wrap(),
        );

    let cloud_box = col()
        .grow(1.0)
        .min_w(0.0)
        .padding(12.0)
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.sage.alpha(0.08))
        .border(t.hair, t.sage.alpha(0.32))
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(5.0)
                        .child(glass_icon(t, &ic::EYE, 13.0, t.sage))
                        .child(
                            text("Exact Text Sent to Cloud AI")
                                .font(typo::label())
                                .color(t.sage),
                        ),
                )
                .child(badge(
                    t,
                    format!(
                        "{shielded_count} token{} shielded",
                        if shielded_count == 1 { "" } else { "s" }
                    ),
                    t.sage,
                )),
        )
        .child(
            text(ai_text)
                .font(typo::mono())
                .color(t.content)
                .wrap(),
        );

    // 3. Field-level protection chips
    let mut field_chips = row().w_full().min_w(0.0).flex_wrap().gap(6.0);
    for (fid, flabel) in PROTECTED_FIELD_CHOICES {
        let active = pv.is_some_and(|p| {
            p.protected_fields
                .iter()
                .any(|x| x.eq_ignore_ascii_case(fid))
        });
        let id_owned = fid.to_string();
        field_chips = field_chips.child(chip_button(
            t,
            format!("privacy-field-{fid}"),
            if active {
                format!("✓ {flabel}")
            } else {
                flabel.to_string()
            },
            None,
            active && protect_profile,
            format!("Protect {flabel} with a local {{{{TOKEN}}}} before cloud AI calls"),
            move |st: &mut WatchmanState| st.toggle_privacy_field_action(id_owned.clone()),
        ));
    }

    // 4. Live two-way verifier: Tokenize for Cloud + Restore Locally
    let mut tester = col()
        .w_full()
        .gap(8.0)
        .child(
            text("Verify live: type a message with your name, city, card, or secret — see what cloud AI receives, then restore it locally.")
                .font(typo::small())
                .color(t.content_muted),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "privacy-sample-in",
                    &s.profile.sample_input,
                    "e.g. Book a hotel for Alex in Austin using my Personal Visa",
                    Some(&ic::SHIELD),
                    |st: &mut WatchmanState| &mut st.profile.sample_input,
                )))
                .child(button(
                    t,
                    "privacy-tok-btn",
                    "Preview AI View",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::EYE),
                    None,
                    Some("Tokenize text locally via POST /memory/privacy/tokenize"),
                    |st: &mut WatchmanState| st.preview_privacy_tokenize_action(),
                ))
                .child(button(
                    t,
                    "privacy-detok-btn",
                    "Restore Locally",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::LOCK),
                    None,
                    Some("Detokenize {{TOKENS}} back to real values strictly on-device (POST /memory/privacy/detokenize)"),
                    |st: &mut WatchmanState| st.restore_privacy_detokenize_action(),
                )),
        );

    if let Some(ref masked) = s.profile.sample_masked {
        let tok_summary = if s.profile.sample_tokens.is_empty() {
            "No protected tokens matched in that sample.".to_string()
        } else {
            format!("Masked locally before cloud: {}", s.profile.sample_tokens.join(", "))
        };
        tester = tester.child(
            col()
                .key("privacy-sample-result")
                .w_full()
                .padding(10.0)
                .gap(4.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.sage.alpha(0.08))
                .border(t.hair, t.sage.alpha(0.28))
                .child(
                    text(format!("Cloud AI receives: {masked}"))
                        .font(typo::mono())
                        .color(t.content)
                        .wrap(),
                )
                .child(text(tok_summary).font(typo::badge()).color(t.sage)),
        );
    }

    if let Some(ref restored) = s.profile.sample_restored {
        tester = tester.child(
            col()
                .key("privacy-restored-result")
                .w_full()
                .padding(10.0)
                .gap(4.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(
                    text(if s.mask_emails {
                        "Restored locally on your device: ••••••••••••••••••••".to_string()
                    } else {
                        format!("Restored locally on your device: {restored}")
                    })
                    .font(typo::mono())
                    .color(t.content)
                    .wrap(),
                ),
        );
    }

    let inspector_surface = form_surface(
        t,
        Some("What AI Actually Sees"),
        col()
            .w_full()
            .gap(12.0)
            .child(row().w_full().gap(12.0).child(local_box).child(cloud_box))
            .child(
                col()
                    .w_full()
                    .gap(6.0)
                    .child(
                        text("Protected fields (replaced with local {{TOKEN}} before any cloud call):")
                            .font(typo::small())
                            .color(t.content_muted),
                    )
                    .child(field_chips),
            )
            .child(glass_divider(t))
            .child(tester),
    );

    // 5. Personal Vault (All 9 categories)
    let vault_items = pv.map(|p| p.vault_catalog.as_slice()).unwrap_or(&[]);
    let mut vault_col = col().w_full().gap(10.0).child(
        text("Stored locally only. Cloud AI sees only safe labels & {{TOKEN}} placeholders; payment cards, links, and government IDs always require an Owner Approval Card before unlocking locally.")
            .font(typo::small())
            .color(t.content_muted)
            .wrap(),
    );

    if vault_items.is_empty() {
        vault_col = vault_col.child(
            text("No vault items saved yet. Add a payment card, payment link, shipping address, passport/ID, or business tax ID below.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        let mut vlist = col().w_full();
        for (idx, item) in vault_items.iter().enumerate() {
            if idx > 0 {
                vlist = vlist.child(glass_divider(t));
            }
            let vid = item.id.clone();
            vlist = vlist.child(
                row()
                    .key(format!("vault-item-{}", item.id))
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
                                    .child(badge(
                                        t,
                                        item.category.replace('_', " ").to_uppercase(),
                                        t.content_faint,
                                    ))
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
                    )
                    .child(icon_button(
                        t,
                        format!("vault-del-{}", item.id),
                        &ic::TRASH2,
                        "Remove from Local Vault",
                        26.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.remove_vault_item_action(vid.clone()),
                    )),
            );
        }
        vault_col = vault_col.child(glass_card(t, vlist));
    }

    let cur_cat = vault_category_spec(&s.profile.vault_category);
    let cat_opts: Vec<DropdownOption> = VAULT_CATEGORIES
        .iter()
        .map(|c| DropdownOption::simple(c.id, c.label))
        .collect();

    let cat_dd = dropdown(
        "vault-category",
        t,
        kit,
        overlays,
        s.profile.vault_category_dd_open,
        Placement::BottomStart,
        240.0,
        None,
        cur_cat.label,
        None,
        false,
        Some("Vault category"),
        &cat_opts,
        cur_cat.id,
        None,
        |st: &mut WatchmanState| {
            st.profile.vault_category_dd_open = !st.profile.vault_category_dd_open;
        },
        |st: &mut WatchmanState| st.profile.vault_category_dd_open = false,
        |st: &mut WatchmanState, id| st.set_vault_category(id),
    );

    vault_col = vault_col.child(
        col()
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(10.0)
                    .child(cat_dd)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "vault-label-in",
                        &s.profile.vault_label_input,
                        cur_cat.placeholder_label,
                        None,
                        |st: &mut WatchmanState| &mut st.profile.vault_label_input,
                    ))),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(10.0)
                    .child(el().grow(1.4).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "vault-value-in",
                        &s.profile.vault_value_input,
                        cur_cat.placeholder_value,
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.profile.vault_value_input,
                    )))
                    .child(el().w(200.0).child(glass_input(
                        t,
                        kit,
                        "vault-token-in",
                        &s.profile.vault_token_input,
                        "Token key (optional)",
                        None,
                        |st: &mut WatchmanState| &mut st.profile.vault_token_input,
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
                        "vault-approval-cb",
                        "Require Owner Approval Card before local unlock/autofill",
                        s.profile.vault_require_approval,
                        |st: &mut WatchmanState| {
                            st.profile.vault_require_approval = !st.profile.vault_require_approval;
                        },
                    ))
                    .child(button(
                        t,
                        "vault-add-btn",
                        "Add to Local Vault",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("Store locally in Inmem Privacy Vault (POST /memory/privacy/vault)"),
                        |st: &mut WatchmanState| st.add_vault_item_action(),
                    )),
            ),
    );

    if let Some(ref err) = s.profile.privacy_error {
        vault_col = vault_col.child(text(err.clone()).font(typo::small()).color(t.danger));
    }

    let vault_surface = form_surface(
        t,
        Some("Personal Vault (Payments, Addresses, IDs & Links)"),
        vault_col,
    );

    col()
        .w_full()
        .gap(16.0)
        .child(policy_group)
        .child(inspector_surface)
        .child(vault_surface)
}
