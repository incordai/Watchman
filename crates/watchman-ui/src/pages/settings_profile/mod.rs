//! Settings › Profile (`ProfilePage.tsx` 1:1 pure-Rust GPU port).
//!
//! 4 compact left-aligned icon tabs:
//! 1. **About** (`USER`) — Assistant database profile (name, city, country, DOB, job, interests)
//!    + live "Tell me about yourself" voice/note modal (`GET/POST /memory/user/profile`)
//! 2. **People** (`USERS`) — Contacts synced from WhatsApp, Email, X & Chat with relationship
//!    tagging, family/friends/business/services grouping, and inline nickname/aka editor
//!    (`GET /memory/dna/snapshot`, `PATCH/PUT /memory/dna/entry/...`)
//! 3. **Payments** (`ZAP`) — Non-custodial Web3 Crypto (BNB, ETH, Polygon, Base + WalletConnect v2)
//!    AND encrypted local Payment Cards & Payment Links
//! 4. **Privacy** (`SHIELD`) — Cloud Privacy Shield ("What AI Actually Sees" vs Stored Locally),
//!    protected fields, live Tokenize → Cloud / Restore Locally tester, and Personal Vault

#![forbid(unsafe_code)]

mod payments;
mod privacy;

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    PROFILE_PEOPLE_GROUPS, RELATIONSHIP_OPTIONS, UserProfileStatus, format_relation_label,
    is_assigned_relation, normalize_relation_value, read_relationship_aliases, relation_category,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, form_surface,
    glass_card, glass_divider, glass_icon, glass_input, glass_modal, icon_button, segment_button,
    segmented_tray, settings_tabs, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::profile::ProfileTab;
use crate::state::WatchmanState;

const PROFILE_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "about",
        label: "About",
        icon: &ic::USER,
        description: Some(
            "Every chat, agent and voice reply knows who is asking: it calls you by your name and fits its answers to you.",
        ),
    },
    SettingsTabDef {
        id: "people",
        label: "People",
        icon: &ic::USERS,
        description: Some(
            "Contacts from WhatsApp, Email, X, and chat with their relationship to you (Family, Friends, Business, Services).",
        ),
    },
    SettingsTabDef {
        id: "payments",
        label: "Payments",
        icon: &ic::ZAP,
        description: Some(
            "Non-custodial Web3 crypto wallets (BNB, ETH, Polygon, Base) and local-only encrypted Payment Cards & Links.",
        ),
    },
    SettingsTabDef {
        id: "privacy",
        label: "Privacy",
        icon: &ic::SHIELD,
        description: Some(
            "Cloud AI never sees your real personal data — Watchman replaces it with local tokens and restores it strictly on your device.",
        ),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab_bar = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(settings_tabs(
            t,
            "profile",
            &PROFILE_TABS,
            s.profile.tab.id(),
            |st: &mut WatchmanState, id| {
                st.set_profile_tab(ProfileTab::from_id(id));
            },
        ))
        .child(button(
            t,
            "profile-refresh-btn",
            if s.profile.loading { "Syncing…" } else { "Refresh" },
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Reload Profile, People, Payments & Privacy from local Inmem engine"),
            |st: &mut WatchmanState| st.refresh_profile_all(),
        ));

    let body = match s.profile.tab {
        ProfileTab::About => about_tab(s, t, kit, overlays).key("profile-panel-about"),
        ProfileTab::People => people_tab(s, t, kit, overlays).key("profile-panel-people"),
        ProfileTab::Payments => payments::view(s, t, kit, overlays).key("profile-panel-payments"),
        ProfileTab::Privacy => privacy::view(s, t, kit, overlays).key("profile-panel-privacy"),
    };

    col()
        .key("settings-profile-page")
        .w_full()
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

// ═══════════════════════ TAB 1: ABOUT YOU ═══════════════════════

fn field_col(t: &WatchmanTheme, label: &str, input: El) -> El {
    col()
        .grow(1.0)
        .min_w(0.0)
        .gap(5.0)
        .child(text(label).font(typo::small()).color(t.content_muted))
        .child(input)
}

/// Exact same `glass_input` pressed-edge styling, hiding only the text behind bullets when masked.
fn masked_preview_box(
    t: &WatchmanTheme,
    key: &'static str,
    leading_icon: Option<&'static rune::Icon>,
) -> El {
    let mut wrap = with_glass_pressed_edge(
        row()
            .key(key)
            .w_full()
            .min_w(0.0)
            .h(30.0)
            .px(9.0)
            .gap(7.0)
            .center_y(),
        t,
        dim::RADIUS_CHIP,
    );
    if let Some(g) = leading_icon {
        wrap = wrap.child(glass_icon(t, g, 13.0, t.content_faint));
    }
    wrap.child(text("••••••••••••").font(typo::mono()).color(t.content_muted))
}

fn about_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    if s.profile.profile_status == UserProfileStatus::Unavailable {
        return form_surface(
            t,
            Some("About you"),
            text("This machine's memory engine doesn't keep a profile yet. Update Inmem to enable local assistant profiles.")
                .font(typo::body())
                .color(t.content_muted)
                .wrap(),
        );
    }

    let is_masked = s.mask_emails && !s.profile.reveal_profile;
    let submit_label = if s.profile.profile_status == UserProfileStatus::Saved {
        "Save changes"
    } else {
        "Save"
    };

    let mut top_actions = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(button(
            t,
            "profile-tell-btn",
            "Tell me about yourself",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::MIC),
            None,
            Some("Speak or write freely about yourself to auto-fill your assistant profile locally"),
            |st: &mut WatchmanState| {
                st.profile.tell_modal_open = true;
                st.profile.tell_notice = None;
            },
        ));
    if s.mask_emails {
        top_actions = top_actions.child(button(
            t,
            "profile-reveal-toggle-btn",
            if s.profile.reveal_profile {
                "Hide"
            } else {
                "Reveal"
            },
            ButtonKind::Ghost,
            ButtonSize::Sm,
            Some(if s.profile.reveal_profile {
                &ic::EYE_OFF
            } else {
                &ic::EYE
            }),
            None,
            Some("Temporarily reveal or mask your profile fields for editing while Privacy Masking is on"),
            |st: &mut WatchmanState| {
                st.profile.reveal_profile = !st.profile.reveal_profile;
            },
        ));
    }

    let name_field = field_col(
        t,
        "Your name *",
        if is_masked && !s.profile.name_input.text.trim().is_empty() {
            masked_preview_box(t, "profile-name-in", Some(&ic::USER))
        } else {
            glass_input(
                t,
                kit,
                "profile-name-in",
                &s.profile.name_input,
                "What should the AI call you?",
                Some(&ic::USER),
                |st: &mut WatchmanState| &mut st.profile.name_input,
            )
        },
    );

    let row_location = row()
        .w_full()
        .gap(12.0)
        .child(field_col(
            t,
            "Where you live",
            if is_masked && !s.profile.place_input.text.trim().is_empty() {
                masked_preview_box(t, "profile-place-in", None)
            } else {
                glass_input(
                    t,
                    kit,
                    "profile-place-in",
                    &s.profile.place_input,
                    "City",
                    None,
                    |st: &mut WatchmanState| &mut st.profile.place_input,
                )
            },
        ))
        .child(field_col(
            t,
            "Country",
            if is_masked && !s.profile.country_input.text.trim().is_empty() {
                masked_preview_box(t, "profile-country-in", None)
            } else {
                glass_input(
                    t,
                    kit,
                    "profile-country-in",
                    &s.profile.country_input,
                    "Country",
                    None,
                    |st: &mut WatchmanState| &mut st.profile.country_input,
                )
            },
        ));

    let row_dob_job = row()
        .w_full()
        .gap(12.0)
        .child(field_col(
            t,
            "Date of birth (YYYY-MM-DD)",
            if is_masked && !s.profile.dob_input.text.trim().is_empty() {
                masked_preview_box(t, "profile-dob-in", None)
            } else {
                glass_input(
                    t,
                    kit,
                    "profile-dob-in",
                    &s.profile.dob_input,
                    "YYYY-MM-DD",
                    None,
                    |st: &mut WatchmanState| &mut st.profile.dob_input,
                )
            },
        ))
        .child(field_col(
            t,
            "What you do",
            if is_masked && !s.profile.job_input.text.trim().is_empty() {
                masked_preview_box(t, "profile-job-in", None)
            } else {
                glass_input(
                    t,
                    kit,
                    "profile-job-in",
                    &s.profile.job_input,
                    "Your work or role",
                    None,
                    |st: &mut WatchmanState| &mut st.profile.job_input,
                )
            },
        ));

    let interests_field = field_col(
        t,
        "Interests",
        if is_masked && !s.profile.interests_input.text.trim().is_empty() {
            masked_preview_box(t, "profile-interests-in", None)
        } else {
            glass_input(
                t,
                kit,
                "profile-interests-in",
                &s.profile.interests_input,
                "Separated by commas, e.g. chess, music, AI",
                None,
                |st: &mut WatchmanState| &mut st.profile.interests_input,
            )
        },
    );

    let mut footer_row = row()
        .w_full()
        .center_y()
        .gap(12.0)
        .child(button(
            t,
            "profile-save-btn",
            if s.profile.about_saving {
                "Saving…"
            } else {
                submit_label
            },
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::SAVE),
            None,
            Some("Save to your local assistant memory database (POST /memory/user/profile)"),
            |st: &mut WatchmanState| st.save_profile_about(),
        ));

    if s.profile.about_saved_ok {
        footer_row = footer_row.child(
            text("Saved. Your next reply uses it.")
                .font(typo::small())
                .color(t.sage),
        );
    } else if let Some(ref err) = s.profile.about_error {
        footer_row = footer_row.child(text(err.clone()).font(typo::small()).color(t.danger));
    } else if let Some(ref note) = s.profile.tell_notice {
        footer_row = footer_row.child(
            text(note.clone())
                .font(typo::small())
                .color(t.content_muted),
        );
    }

    let mut form = col()
        .w_full()
        .gap(12.0)
        .child(top_actions)
        .child(name_field)
        .child(row_location)
        .child(row_dob_job)
        .child(interests_field);

    // Show what the assistant memory database currently injects (local vs shielded)
    if !s.profile.saved_line.is_empty() {
        let shield_on = s.profile.privacy_protected.unwrap_or(false);
        let preview_text = if shield_on {
            s.profile
                .tokenized_line
                .as_deref()
                .unwrap_or(&s.profile.saved_line)
        } else {
            &s.profile.saved_line
        };
        form = form.child(
            row()
                .w_full()
                .px(10.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text(if shield_on {
                                "Assistant context line (Cloud Privacy Shielded)"
                            } else {
                                "Assistant context line"
                            })
                            .font(typo::badge())
                            .color(if shield_on { t.sage } else { t.content_faint }),
                        )
                        .child(
                            text(if is_masked {
                                "••••••••••••••••"
                            } else {
                                preview_text
                            })
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .wrap(),
                        ),
                )
                .child(badge(
                    t,
                    if shield_on { "Shielded" } else { "Local DB" },
                    if shield_on { t.sage } else { t.accent },
                )),
        );
    }

    form = form.child(footer_row);

    // "Tell me about yourself" voice/note modal
    if s.profile.tell_modal_open {
        overlays.push(glass_modal(
            "profile-tell-modal",
            t,
            "Tell me about yourself",
            Some("Speak or write freely — Watchman extracts your profile fields strictly locally. Nothing is saved until you click Save."),
            480.0,
            col()
                .w_full()
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(button(
                            t,
                            "profile-tell-mic-btn",
                            if s.profile.tell_recording {
                                "Listening (5s)…"
                            } else {
                                "Dictate with mic"
                            },
                            if s.profile.tell_recording {
                                ButtonKind::Primary
                            } else {
                                ButtonKind::Secondary
                            },
                            ButtonSize::Sm,
                            Some(&ic::MIC),
                            None,
                            Some("Record 5 seconds using local Inmem speech-to-text"),
                            |st: &mut WatchmanState| st.dictate_about_you_note(),
                        ))
                        .children(s.profile.tell_notice.clone().map(|m| {
                            text(m)
                                .font(typo::small())
                                .color(t.content_muted)
                                .wrap()
                                .grow(1.0)
                                .min_w(0.0)
                        })),
                )
                .child(glass_input(
                    t,
                    kit,
                    "profile-tell-note-in",
                    &s.profile.tell_note_input,
                    "e.g. My name is Alex, I live in Austin, USA. I work as a founder and enjoy AI, music, and chess.",
                    None,
                    |st: &mut WatchmanState| &mut st.profile.tell_note_input,
                )),
            Some(button(
                t,
                "profile-tell-apply-btn",
                if s.profile.tell_summarizing {
                    "Extracting…"
                } else {
                    "Fill in form"
                },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::CHECK),
                None,
                Some("Extract factual profile fields locally into the About form"),
                |st: &mut WatchmanState| st.summarize_about_you_action(),
            )),
            |st: &mut WatchmanState| st.profile.tell_modal_open = false,
        ));
    }

    form_surface(t, Some("About you"), form)
}

// ═══════════════════════ TAB 2: PEOPLE (CONTACTS & RELATIONSHIPS) ═══════════════════════

fn channel_display_name(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "whatsapp" | "wa" => "WhatsApp".into(),
        "email" | "gmail" | "imap" | "mail" => "Email".into(),
        "x" | "twitter" => "X".into(),
        "discord" => "Discord".into(),
        "github" => "GitHub".into(),
        "telegram" => "Telegram".into(),
        "chat" | "watchman" => "Chat".into(),
        other => other.to_string(),
    }
}

fn people_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let total_contacts = s.profile.people.len();
    let tagged_count = s
        .profile
        .people
        .iter()
        .filter(|p| is_assigned_relation(&p.relation))
        .count();

    let query = s.profile.people_search.text.trim().to_lowercase();

    let filtered: Vec<_> = s
        .profile
        .people
        .iter()
        .filter(|p| s.profile.people_show_all || is_assigned_relation(&p.relation))
        .filter(|p| {
            if query.is_empty() {
                return true;
            }
            p.display_name.to_lowercase().contains(&query)
                || p.relation.to_lowercase().contains(&query)
                || p.tone_notes.to_lowercase().contains(&query)
                || p.channels
                    .iter()
                    .any(|(k, v)| k.to_lowercase().contains(&query) || v.to_lowercase().contains(&query))
        })
        .collect();

    let header = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(
                            text(format!(
                                "{tagged_count} tagged{}",
                                if total_contacts > tagged_count {
                                    format!(" of {total_contacts} contacts")
                                } else {
                                    String::new()
                                }
                            ))
                            .font(typo::small())
                            .color(t.content_muted),
                        )
                        .child(segmented_tray(
                            t,
                            vec![
                                segment_button(
                                    t,
                                    "people-filter-tagged",
                                    "Key people",
                                    !s.profile.people_show_all,
                                    |st: &mut WatchmanState, _| st.profile.people_show_all = false,
                                ),
                                segment_button(
                                    t,
                                    "people-filter-all",
                                    format!("All contacts ({total_contacts})"),
                                    s.profile.people_show_all,
                                    |st: &mut WatchmanState, _| st.profile.people_show_all = true,
                                ),
                            ],
                        )),
                )
                .child(button(
                    t,
                    "people-sync-btn",
                    if s.profile.people_syncing {
                        "Syncing…"
                    } else {
                        "Sync contacts"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH_CW),
                    None,
                    Some("Pull fresh contacts from WhatsApp, Email, X & chat into DNA"),
                    |st: &mut WatchmanState| st.sync_people_contacts_action(),
                )),
        )
        .child(el().w_full().max_w(340.0).child(glass_input(
            t,
            kit,
            "people-search-in",
            &s.profile.people_search,
            "Search name, WhatsApp, email…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.profile.people_search,
        )));

    let relation_options: Vec<DropdownOption> = RELATIONSHIP_OPTIONS
        .iter()
        .map(|opt| DropdownOption::simple(opt.value, opt.label).with_subtitle(opt.category.label()))
        .collect();

    let mut content = col().w_full().gap(12.0);
    let mut rendered_any = false;

    for group_cat in PROFILE_PEOPLE_GROUPS {
        let group_items: Vec<_> = filtered
            .iter()
            .copied()
            .filter(|p| relation_category(&p.relation) == group_cat)
            .collect();
        if group_items.is_empty() {
            continue;
        }
        rendered_any = true;

        let mut list = col().w_full();
        for (idx, person) in group_items.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let cid = person.contact_id.clone();
            let norm_rel = normalize_relation_value(&person.relation);
            let aliases = read_relationship_aliases(&person.tone_notes);
            let is_editing = s.profile.people_editing_id.as_deref() == Some(cid.as_str());
            let is_dd_open = s.profile.people_open_relation_dd.as_deref() == Some(cid.as_str());
            let shown_name = if s.mask_emails {
                watchman_kit::mask_email(&person.display_name, true)
            } else {
                person.display_name.clone()
            };

            let mut info_row = row()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .clip_x()
                .center_y()
                .gap(6.0)
                .child(
                    text(shown_name)
                        .font(typo::body_medium())
                        .color(t.content)
                        .min_w(0.0)
                        .shrink()
                        .truncate(),
                );

            if !aliases.is_empty() {
                info_row = info_row.child(badge(
                    t,
                    if s.mask_emails {
                        "aka •••".to_string()
                    } else {
                        format!("aka {}", aliases.join(", "))
                    },
                    t.content_muted,
                ));
            }

            info_row = info_row.child(badge(
                t,
                format_relation_label(&person.relation),
                if is_assigned_relation(&person.relation) {
                    t.accent
                } else {
                    t.content_faint
                },
            ));

            // Source contact channel badges (WhatsApp, Email, X, etc.)
            for (ch_key, ch_val) in person.channels.iter().take(3) {
                let ch_lbl = channel_display_name(ch_key);
                let hint = if s.mask_emails {
                    ch_lbl.clone()
                } else if !ch_val.is_empty() && ch_val.len() <= 26 {
                    format!("{ch_lbl}: {ch_val}")
                } else {
                    ch_lbl
                };
                info_row = info_row.child(badge(t, hint, t.sage));
            }

            let cid_edit = cid.clone();
            let name_for_edit = person.display_name.clone();
            let aliases_for_edit = aliases.join(", ");
            let cid_dd = cid.clone();
            let cid_pick = cid.clone();

            let rel_dd = dropdown(
                format!("people-rel-{cid}"),
                t,
                kit,
                overlays,
                is_dd_open,
                Placement::BottomEnd,
                220.0,
                None,
                format_relation_label(&person.relation),
                None,
                false,
                Some("Assign relationship with you"),
                &relation_options,
                &norm_rel,
                Some((&s.profile.people_relation_search, |st: &mut WatchmanState| {
                    &mut st.profile.people_relation_search
                })),
                move |st: &mut WatchmanState| {
                    if st.profile.people_open_relation_dd.as_deref() == Some(cid_dd.as_str()) {
                        st.profile.people_open_relation_dd = None;
                    } else {
                        st.profile.people_open_relation_dd = Some(cid_dd.clone());
                        st.profile.people_relation_search = TextEdit::default();
                    }
                },
                |st: &mut WatchmanState| st.profile.people_open_relation_dd = None,
                move |st: &mut WatchmanState, next_rel| {
                    st.update_person_relation_action(cid_pick.clone(), next_rel);
                },
            );

            let mut controls = row().shrink_by(0.0).center_y().gap(6.0);
            if !is_editing {
                controls = controls.child(icon_button(
                    t,
                    format!("people-edit-{cid}"),
                    &ic::PENCIL,
                    "Edit name & nickname / 2nd name for AI",
                    26.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        st.profile.people_editing_id = Some(cid_edit.clone());
                        st.profile.people_draft_name = TextEdit::new(&name_for_edit);
                        st.profile.people_draft_aliases = TextEdit::new(&aliases_for_edit);
                    },
                ));
            }
            controls = controls.child(rel_dd);

            let mut item_col = col()
                .key(format!("profile-person-{cid}"))
                .w_full()
                .px(12.0)
                .py(8.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .child(info_row)
                        .child(controls),
                );

            if is_editing {
                let cid_save = cid.clone();
                item_col = item_col.child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "people-draft-name-in",
                            &s.profile.people_draft_name,
                            "Contact name",
                            None,
                            |st: &mut WatchmanState| &mut st.profile.people_draft_name,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "people-draft-alias-in",
                            &s.profile.people_draft_aliases,
                            "Nickname / 2nd name for AI (e.g. Marjorie)",
                            None,
                            |st: &mut WatchmanState| &mut st.profile.people_draft_aliases,
                        )))
                        .child(button(
                            t,
                            "people-save-id-btn",
                            "Save",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.save_person_identity_action(cid_save.clone());
                            },
                        ))
                        .child(icon_button(
                            t,
                            "people-cancel-edit-btn",
                            &ic::CLOSE,
                            "Cancel",
                            24.0,
                            false,
                            false,
                            |st: &mut WatchmanState| st.profile.people_editing_id = None,
                        )),
                );
            }

            list = list.child(item_col);
        }

        content = content.child(
            col()
                .key(format!("people-grp-{}", group_cat.id()))
                .w_full()
                .gap(6.0)
                .child(
                    text(group_cat.label().to_uppercase())
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(glass_card(t, list)),
        );
    }

    if !rendered_any {
        let empty_msg = if total_contacts == 0 {
            "No contacts synced yet from WhatsApp, Email, X, or Chat. Connect your channels in Settings › Connectors and click Sync contacts — tagged people automatically show up here."
        } else if !s.profile.people_show_all {
            "No contacts have a specific relationship assigned yet. Switch to \"All contacts\" above to tag your WhatsApp, Email & X contacts (Wife, Daughter, Mother, Best Friend, Business Partner, Driver, Doctor…)."
        } else {
            "No contacts match your search."
        };
        content = content.child(glass_card(
            t,
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .gap(10.0)
                .child(glass_icon(t, &ic::USERS, 16.0, t.content_faint))
                .child(
                    text(empty_msg)
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap()
                        .grow(1.0)
                        .min_w(0.0),
                ),
        ));
    }

    col().w_full().gap(12.0).child(header).child(content)
}
