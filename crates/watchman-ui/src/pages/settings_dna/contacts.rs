//! Settings › DNA › User › Contacts (`DnaTablesSection.tsx` Contacts + WhatsApp Country-Code Fixer).
//!
//! - Cleanly segmented into category tabs (`Family`, `Business & Work`, `Friends`, `Home & Services`,
//!   `Unassigned`, `All`) with live counts so long WhatsApp/Email contact lists stay fast & compact.
//! - Every contact row has an inline **Category / Relationship** dropdown (immediately moves the
//!   contact into the right tab and syncs `people.family`/`people.friends` in `dna.redb`),
//!   **Media sharing** selector (`Ask`/`Allow`/`Deny`), inline **Name + AI Nickname + Phone** editor,
//!   and **WhatsApp Country-Code Fixer** (detects local numbers missing `+<cc>` that break AI WhatsApp
//!   sending, with 1-click individual `+XX Fix` AND `Fix all missing codes (N)` batch action).

#![forbid(unsafe_code)]

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    COUNTRY_DIAL_CODES, RELATIONSHIP_OPTIONS, RelationshipCategory, format_relation_label,
    inspect_whatsapp_contact_phone, is_assigned_relation, normalize_relation_value,
    normalize_whatsapp_e164, read_media_sharing_policy, read_relationship_aliases,
    relation_category, strip_structured_relationship_notes,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, dropdown, glass_card, glass_divider,
    glass_icon, glass_input, icon_button, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::dna::DnaContactCatTab;
use crate::state::WatchmanState;

fn media_label(p: &str) -> &'static str {
    match p {
        "allow" => "Media: Allow",
        "deny" => "Media: Deny",
        _ => "Media: Ask",
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let all = &s.dna.snapshot.dna_relationships;
    let query = s.dna.contacts_search.text.trim().to_lowercase();
    let dial = s.dna.active_dial_code();

    // Count contacts per category tab + count missing WhatsApp country codes
    let mut c_family = 0usize;
    let mut c_business = 0usize;
    let mut c_friends = 0usize;
    let mut c_services = 0usize;
    let mut c_unassigned = 0usize;
    let mut missing_cc_count = 0usize;

    for r in all {
        if inspect_whatsapp_contact_phone(&r.channels).is_some_and(|a| a.missing_country_code) {
            missing_cc_count += 1;
        }
        if !is_assigned_relation(&r.relation) {
            c_unassigned += 1;
        } else {
            match relation_category(&r.relation) {
                RelationshipCategory::Family => c_family += 1,
                RelationshipCategory::Business => c_business += 1,
                RelationshipCategory::Friends => c_friends += 1,
                RelationshipCategory::Services => c_services += 1,
                RelationshipCategory::Other => c_unassigned += 1,
            }
        }
    }

    // 1. WhatsApp Country-Code Normalization Bar
    let dial_opts: Vec<DropdownOption> = COUNTRY_DIAL_CODES
        .iter()
        .map(|(code, label)| DropdownOption::simple(*code, *label))
        .collect();
    let cur_dial_label = COUNTRY_DIAL_CODES
        .iter()
        .find(|(code, _)| *code == s.dna.default_dial_code)
        .map(|(_, l)| *l)
        .unwrap_or(&s.dna.default_dial_code);

    let dial_dd = dropdown(
        "dna-wa-dial-code",
        t,
        kit,
        overlays,
        s.dna.dial_code_dd_open,
        Placement::BottomStart,
        200.0,
        None,
        cur_dial_label,
        None,
        false,
        Some("Default WhatsApp country code for contacts saved without +XX"),
        &dial_opts,
        &s.dna.default_dial_code,
        None,
        |st: &mut WatchmanState| st.dna.dial_code_dd_open = !st.dna.dial_code_dd_open,
        |st: &mut WatchmanState| st.dna.dial_code_dd_open = false,
        |st: &mut WatchmanState, code| {
            st.dna.default_dial_code = code;
            st.dna.custom_dial_code = TextEdit::default();
            st.dna.dial_code_dd_open = false;
        },
    );

    let wa_cc_bar = row()
        .key("dna-wa-country-code-bar")
        .w_full()
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .radius(dim::RADIUS_CHIP)
        .fill(if missing_cc_count > 0 {
            t.skill.alpha(0.10)
        } else {
            t.selection_subtle
        })
        .border(
            t.hair,
            if missing_cc_count > 0 {
                t.skill.alpha(0.35)
            } else {
                t.stroke
            },
        )
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(
                    t,
                    if missing_cc_count > 0 {
                        &ic::ALERT_CIRCLE
                    } else {
                        &ic::CHECK_CIRCLE
                    },
                    15.0,
                    if missing_cc_count > 0 { t.skill } else { t.sage },
                ))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(
                            text(if missing_cc_count > 0 {
                                format!(
                                    "{missing_cc_count} WhatsApp contact{} missing country code (blocks AI sending)",
                                    if missing_cc_count == 1 { "" } else { "s" }
                                )
                            } else {
                                "WhatsApp country codes look valid (E.164 ready for AI)".to_string()
                            })
                            .font(typo::label())
                            .color(t.content),
                        )
                        .child(
                            text("Pick your default country code (or custom +XX) to normalize local numbers into +XX format in dna.redb.")
                                .font(typo::badge())
                                .color(t.content_muted),
                        ),
                ),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(dial_dd)
                .child(el().w(74.0).child(glass_input(
                    t,
                    kit,
                    "dna-wa-custom-cc",
                    &s.dna.custom_dial_code,
                    "+XX",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.custom_dial_code,
                )))
                .children((missing_cc_count > 0).then(|| {
                    button(
                        t,
                        "dna-wa-fix-all-btn",
                        format!("Fix all ({missing_cc_count}) with {dial}"),
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        Some("Normalize all WhatsApp contacts missing a country code in dna.redb"),
                        |st: &mut WatchmanState| st.fix_all_contact_country_codes(),
                    )
                })),
        );

    // 2. Category sub-tabs + search
    let cat_tabs = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "dna-ccat-family",
                    format!("Family ({c_family})"),
                    s.dna.contact_cat_tab == DnaContactCatTab::Family,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::Family,
                ),
                segment_button(
                    t,
                    "dna-ccat-business",
                    format!("Business ({c_business})"),
                    s.dna.contact_cat_tab == DnaContactCatTab::Business,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::Business,
                ),
                segment_button(
                    t,
                    "dna-ccat-friends",
                    format!("Friends ({c_friends})"),
                    s.dna.contact_cat_tab == DnaContactCatTab::Friends,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::Friends,
                ),
                segment_button(
                    t,
                    "dna-ccat-services",
                    format!("Services ({c_services})"),
                    s.dna.contact_cat_tab == DnaContactCatTab::Services,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::Services,
                ),
                segment_button(
                    t,
                    "dna-ccat-unassigned",
                    format!("Unassigned ({c_unassigned})"),
                    s.dna.contact_cat_tab == DnaContactCatTab::Unassigned,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::Unassigned,
                ),
                segment_button(
                    t,
                    "dna-ccat-all",
                    format!("All ({})", all.len()),
                    s.dna.contact_cat_tab == DnaContactCatTab::All,
                    |st: &mut WatchmanState, _| st.dna.contact_cat_tab = DnaContactCatTab::All,
                ),
            ],
        ))
        .child(el().w(200.0).child(glass_input(
            t,
            kit,
            "dna-contacts-search",
            &s.dna.contacts_search,
            "Search contacts, phone…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.dna.contacts_search,
        )));

    // 3. Filter contacts for the active category tab
    let visible: Vec<_> = all
        .iter()
        .filter(|r| {
            let cat_ok = match s.dna.contact_cat_tab {
                DnaContactCatTab::All => true,
                DnaContactCatTab::Unassigned => {
                    !is_assigned_relation(&r.relation)
                        || relation_category(&r.relation) == RelationshipCategory::Other
                }
                DnaContactCatTab::Family => {
                    is_assigned_relation(&r.relation)
                        && relation_category(&r.relation) == RelationshipCategory::Family
                }
                DnaContactCatTab::Business => {
                    is_assigned_relation(&r.relation)
                        && relation_category(&r.relation) == RelationshipCategory::Business
                }
                DnaContactCatTab::Friends => {
                    is_assigned_relation(&r.relation)
                        && relation_category(&r.relation) == RelationshipCategory::Friends
                }
                DnaContactCatTab::Services => {
                    is_assigned_relation(&r.relation)
                        && relation_category(&r.relation) == RelationshipCategory::Services
                }
            };
            if !cat_ok {
                return false;
            }
            if query.is_empty() {
                return true;
            }
            r.display_name.to_lowercase().contains(&query)
                || r.relation.to_lowercase().contains(&query)
                || r.tone_notes.to_lowercase().contains(&query)
                || r.channels.iter().any(|(k, v)| {
                    k.to_lowercase().contains(&query) || v.to_lowercase().contains(&query)
                })
        })
        .collect();

    let rel_opts: Vec<DropdownOption> = RELATIONSHIP_OPTIONS
        .iter()
        .map(|opt| DropdownOption::simple(opt.value, opt.label).with_subtitle(opt.category.label()))
        .collect();
    let media_opts = vec![
        DropdownOption::simple("ask", "Media: Ask"),
        DropdownOption::simple("allow", "Media: Allow"),
        DropdownOption::simple("deny", "Media: Deny"),
    ];

    let list_el = if visible.is_empty() {
        glass_card(
            t,
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .gap(10.0)
                .child(glass_icon(t, &ic::USERS, 16.0, t.content_faint))
                .child(
                    text(if all.is_empty() {
                        "No contacts synced in dna.redb yet. Click Run Observer above to pull WhatsApp, Email, and X contacts."
                    } else {
                        "No contacts in this category yet. Pick a relationship on any Unassigned contact to file them into Family, Business, Friends, or Services."
                    })
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap()
                    .grow(1.0)
                    .min_w(0.0),
                ),
        )
    } else {
        let mut col_list = col().w_full();
        for (idx, rel) in visible.iter().take(80).enumerate() {
            if idx > 0 {
                col_list = col_list.child(glass_divider(t));
            }
            let cid = rel.contact_id.clone();
            let norm_rel = normalize_relation_value(&rel.relation);
            let aliases = read_relationship_aliases(&rel.tone_notes);
            let media_pol = read_media_sharing_policy(&rel.tone_notes);
            let plain_notes = strip_structured_relationship_notes(&rel.tone_notes);
            let wa_audit = inspect_whatsapp_contact_phone(&rel.channels);
            let is_editing = s.dna.editing_contact_id.as_deref() == Some(cid.as_str());
            let mask_now = s.mask_emails && !s.dna.reveal_all;

            let shown_name = if mask_now {
                watchman_kit::mask_email(&rel.display_name, true)
            } else {
                rel.display_name.clone()
            };

            let mut top_left = row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(6.0)
                .child(
                    text(shown_name)
                        .font(typo::body_medium())
                        .color(t.content)
                        .truncate(),
                );

            if !aliases.is_empty() {
                top_left = top_left.child(badge(
                    t,
                    format!("aka {}", aliases.join(", ")),
                    t.content_muted,
                ));
            }

            if !rel.tier.is_empty() {
                top_left = top_left.child(badge(t, rel.tier.clone(), t.accent));
            }

            for (ch_k, ch_v) in rel.channels.iter().take(2) {
                let shown_ch = if mask_now {
                    ch_k.clone()
                } else if !ch_v.is_empty() && ch_v.len() <= 24 {
                    format!("{ch_k}: {ch_v}")
                } else {
                    ch_k.clone()
                };
                top_left = top_left.child(badge(t, shown_ch, t.sage));
            }

            // Highlight missing WhatsApp country code with instant 1-click fix!
            if let Some(ref audit) = wa_audit
                && audit.missing_country_code
            {
                let preview_fixed = normalize_whatsapp_e164(&audit.raw_value, &dial);
                let cid_fix = cid.clone();
                top_left = top_left
                    .child(badge(t, "No country code", t.skill))
                    .child(button(
                        t,
                        format!("dna-wa-fix-{cid}"),
                        format!("Fix → {preview_fixed}"),
                        ButtonKind::ActiveAccent,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Add E.164 country code in dna.redb so AI can send WhatsApp messages"),
                        move |st: &mut WatchmanState| {
                            st.fix_single_contact_country_code(cid_fix.clone());
                        },
                    ));
            }

            let cid_rel_dd = cid.clone();
            let cid_rel_pick = cid.clone();
            let rel_dd = dropdown(
                format!("dna-crel-{cid}"),
                t,
                kit,
                overlays,
                s.dna.open_rel_dd_contact.as_deref() == Some(cid.as_str()),
                Placement::BottomEnd,
                215.0,
                None,
                format_relation_label(&rel.relation),
                None,
                false,
                Some("Choose contact category & relationship (moves contact to its tab)"),
                &rel_opts,
                &norm_rel,
                Some((&s.dna.rel_dd_search, |st: &mut WatchmanState| {
                    &mut st.dna.rel_dd_search
                })),
                move |st: &mut WatchmanState| {
                    st.dna.open_media_dd_contact = None;
                    if st.dna.open_rel_dd_contact.as_deref() == Some(cid_rel_dd.as_str()) {
                        st.dna.open_rel_dd_contact = None;
                    } else {
                        st.dna.open_rel_dd_contact = Some(cid_rel_dd.clone());
                        st.dna.rel_dd_search = TextEdit::default();
                    }
                },
                |st: &mut WatchmanState| st.dna.open_rel_dd_contact = None,
                move |st: &mut WatchmanState, next_rel| {
                    st.set_dna_contact_relation(cid_rel_pick.clone(), next_rel);
                },
            );

            let cid_med_dd = cid.clone();
            let cid_med_pick = cid.clone();
            let media_dd = dropdown(
                format!("dna-cmedia-{cid}"),
                t,
                kit,
                overlays,
                s.dna.open_media_dd_contact.as_deref() == Some(cid.as_str()),
                Placement::BottomEnd,
                135.0,
                None,
                media_label(media_pol),
                None,
                false,
                Some("Media sharing permission for this contact"),
                &media_opts,
                media_pol,
                None,
                move |st: &mut WatchmanState| {
                    st.dna.open_rel_dd_contact = None;
                    if st.dna.open_media_dd_contact.as_deref() == Some(cid_med_dd.as_str()) {
                        st.dna.open_media_dd_contact = None;
                    } else {
                        st.dna.open_media_dd_contact = Some(cid_med_dd.clone());
                    }
                },
                |st: &mut WatchmanState| st.dna.open_media_dd_contact = None,
                move |st: &mut WatchmanState, pol| {
                    st.set_dna_contact_media_policy(cid_med_pick.clone(), pol);
                },
            );

            let cid_edit = cid.clone();
            let edit_name = rel.display_name.clone();
            let edit_aliases = aliases.join(", ");
            let edit_phone = wa_audit
                .as_ref()
                .map(|a| a.raw_value.clone())
                .unwrap_or_default();
            let cid_lock = cid.clone();
            let locked_now = rel.locked_by_owner;
            let cid_del = cid.clone();

            let controls = row()
                .center_y()
                .gap(4.0)
                .child(rel_dd)
                .child(media_dd)
                .child(icon_button(
                    t,
                    format!("dna-cedit-{cid}"),
                    &ic::PENCIL,
                    "Edit contact name, AI nickname, and WhatsApp country code",
                    24.0,
                    is_editing,
                    false,
                    move |st: &mut WatchmanState| {
                        st.dna.editing_contact_id = Some(cid_edit.clone());
                        st.dna.contact_draft_name = TextEdit::new(&edit_name);
                        st.dna.contact_draft_aliases = TextEdit::new(&edit_aliases);
                        st.dna.contact_draft_phone = TextEdit::new(&edit_phone);
                    },
                ))
                .child(icon_button(
                    t,
                    format!("dna-clock-{cid}"),
                    &ic::LOCK,
                    if locked_now {
                        "Locked against observer overwrites"
                    } else {
                        "Lock entry"
                    },
                    24.0,
                    locked_now,
                    false,
                    move |st: &mut WatchmanState| {
                        st.toggle_dna_entry_lock("dna_relationships", cid_lock.clone(), locked_now);
                    },
                ))
                .child(icon_button(
                    t,
                    format!("dna-cdel-{cid}"),
                    &ic::TRASH2,
                    "Delete contact from dna.redb",
                    24.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        st.delete_dna_entry_action("dna_relationships", cid_del.clone());
                    },
                ));

            let mut row_col = col()
                .key(format!("dna-contact-row-{cid}"))
                .w_full()
                .px(12.0)
                .py(8.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .child(top_left)
                        .child(controls),
                );

            if !plain_notes.is_empty() && !mask_now {
                row_col = row_col.child(
                    text(plain_notes)
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                );
            }

            if is_editing {
                let cid_save = cid.clone();
                row_col = row_col.child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-cdraft-name",
                            &s.dna.contact_draft_name,
                            "Contact name",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.contact_draft_name,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-cdraft-alias",
                            &s.dna.contact_draft_aliases,
                            "Nickname / aka for AI",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.contact_draft_aliases,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-cdraft-phone",
                            &s.dna.contact_draft_phone,
                            "WhatsApp (+919876543210)",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.contact_draft_phone,
                        )))
                        .child(button(
                            t,
                            "dna-cdraft-save",
                            "Save",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.save_dna_contact_edit(cid_save.clone());
                            },
                        ))
                        .child(icon_button(
                            t,
                            "dna-cdraft-cancel",
                            &ic::CLOSE,
                            "Cancel",
                            24.0,
                            false,
                            false,
                            |st: &mut WatchmanState| st.dna.editing_contact_id = None,
                        )),
                );
            }

            col_list = col_list.child(row_col);
        }
        glass_card(t, col_list)
    };

    col()
        .key("dna-user-panel-contacts")
        .w_full()
        .gap(12.0)
        .child(wa_cc_bar)
        .child(cat_tabs)
        .child(list_el)
}
