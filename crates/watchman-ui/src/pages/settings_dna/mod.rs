//! Settings › DNA (`DnaPage.tsx` 1:1 pure-Rust GPU port, backed by Inmem `redb` graph).
//!
//! 4 compact left-aligned icon tabs:
//! 1. **User** (`USER`) — Segmented into 4 sub-tabs so the page stays focused and never oversized:
//!    - **Identity & 3D Helix** (rotating GPU 3D double helix + 11 collapsible groups / 30 fields)
//!    - **Contacts** (WhatsApp/Email/X contacts segmented by Family / Business / Friends / Services / Unassigned
//!      with inline category picker + WhatsApp E.164 country-code fixer!)
//!    - **Voice & Signals** (Platform Voice + Observed Chat Signals)
//!    - **Watchlist & Learning** (Holdings & Learning Map)
//! 2. **Agent** (`BOT`) — Segmented into **Playbook & Soul** (Do/Avoid rules, Soul, RAG KB) + **Outreach & Leads**
//! 3. **Company** (`BUILDING`) — Organization & Department DNA (Coming soon)
//! 4. **Policy** (`SHIELD`) — Data Protection Protocol Grants & live DNA Read Audit Log

#![forbid(unsafe_code)]

mod agent;
mod contacts;
mod helix_3d;
mod outreach_email_rules;
mod policy;
mod tables;

use std::collections::HashMap;

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    DnaIdentityRecord, USER_DNA_GROUPS, inspect_whatsapp_contact_phone, is_assigned_relation,
    relation_category, RelationshipCategory, format_relation_label,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_divider, glass_icon,
    glass_input, icon_button, segment_button, segmented_tray, settings_tabs,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::dna::{DnaTopTab, DnaUserSubTab};
use crate::state::WatchmanState;

use helix_3d::{HelixPairItem, helix_3d_panel};

const DNA_TOP_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "user",
        label: "User",
        icon: &ic::USER,
        description: Some(
            "Your 3D DNA double helix, identity profile, categorized WhatsApp/Email contacts, voice fingerprints, watchlist & learning map (stored in Inmem redb).",
        ),
    },
    SettingsTabDef {
        id: "agent",
        label: "Agent",
        icon: &ic::BOT,
        description: Some(
            "Permanent AI Soul, Do/Avoid behavioral rules & prompts, Hybrid RAG KB, and Outreach & Leads database.",
        ),
    },
    SettingsTabDef {
        id: "company",
        label: "Company",
        icon: &ic::BUILDING,
        description: Some("Shared organization & department DNA (coming soon)."),
    },
    SettingsTabDef {
        id: "policy",
        label: "Policy",
        icon: &ic::SHIELD,
        description: Some(
            "Data Protection Protocol grants and live DNA read audit log controlling what agents may access.",
        ),
    },
];

/// Renders the Settings › DNA page across User, Agent, Company, and Policy tabs.
/// Topic: dna page wiring
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let top_bar = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(settings_tabs(
            t,
            "dna",
            &DNA_TOP_TABS,
            s.dna.top_tab.id(),
            |st: &mut WatchmanState, id| {
                st.set_dna_top_tab(DnaTopTab::from_id(id));
            },
        ))
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "dna-reveal-btn",
                    if s.dna.reveal_all {
                        "Hide DNA"
                    } else {
                        "Show DNA"
                    },
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(if s.dna.reveal_all {
                        &ic::EYE_OFF
                    } else {
                        &ic::EYE
                    }),
                    None,
                    None,
                    |st: &mut WatchmanState| st.dna.reveal_all = !st.dna.reveal_all,
                ))
                .child(button(
                    t,
                    "dna-observe-btn",
                    if s.dna.observing {
                        "Observing…"
                    } else {
                        "Run Observer"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::PLAY),
                    None,
                    Some("Sync WhatsApp/Email/X contacts & distill chat turns into dna.redb"),
                    |st: &mut WatchmanState| st.run_dna_observer_action(),
                ))
                .child(button(
                    t,
                    "dna-refresh-btn",
                    if s.dna.loading { "Syncing…" } else { "Refresh" },
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH_CW),
                    None,
                    Some("Reload live redb DNA snapshot"),
                    |st: &mut WatchmanState| st.refresh_dna_all(),
                )),
        );

    let mut root = col()
        .key("settings-dna-page")
        .w_full()
        .gap(14.0)
        .child(top_bar);

    if let Some(ref msg) = s.dna.notice {
        root = root.child(
            row()
                .w_full()
                .px(12.0)
                .py(7.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.sage.alpha(0.12))
                .border(t.hair, t.sage.alpha(0.32))
                .child(text(msg.clone()).font(typo::small()).color(t.sage).wrap()),
        );
    }
    if let Some(ref err) = s.dna.error {
        root = root.child(
            row()
                .w_full()
                .px(12.0)
                .py(7.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.danger.alpha(0.12))
                .border(t.hair, t.danger.alpha(0.32))
                .child(text(err.clone()).font(typo::small()).color(t.danger).wrap()),
        );
    }

    // Pass overlay stack to Agent and Policy tabs so multi-toggle dropdown popovers float cleanly.
    let body = match s.dna.top_tab {
        DnaTopTab::User => user_tab(s, t, kit, overlays).key("dna-panel-user"),
        DnaTopTab::Agent => agent::view(s, t, kit, overlays),
        // Pass full WatchmanState into live Company & Projects DNA view.
        DnaTopTab::Company => policy::company_view(s, t),
        DnaTopTab::Policy => policy::policy_view(s, t, kit, overlays),
    };

    root.child(body)
}

fn user_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let missing_cc = s
        .dna
        .snapshot
        .dna_relationships
        .iter()
        .filter(|r| inspect_whatsapp_contact_phone(&r.channels).is_some_and(|a| a.missing_country_code))
        .count();

    let contacts_label = if missing_cc > 0 {
        format!(
            "Contacts ({} · {} fix)",
            s.dna.snapshot.dna_relationships.len(),
            missing_cc
        )
    } else {
        format!("Contacts ({})", s.dna.snapshot.dna_relationships.len())
    };

    let sub_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "dna-user-sub-identity",
                    "Identity & 3D Helix",
                    s.dna.user_sub_tab == DnaUserSubTab::Identity,
                    |st: &mut WatchmanState, _| st.dna.user_sub_tab = DnaUserSubTab::Identity,
                ),
                segment_button(
                    t,
                    "dna-user-sub-contacts",
                    contacts_label,
                    s.dna.user_sub_tab == DnaUserSubTab::Contacts,
                    |st: &mut WatchmanState, _| st.dna.user_sub_tab = DnaUserSubTab::Contacts,
                ),
                segment_button(
                    t,
                    "dna-user-sub-voice",
                    format!(
                        "Voice & Signals ({})",
                        s.dna.snapshot.dna_platform_voice.len()
                            + s.dna.snapshot.dna_events_episodic.len()
                    ),
                    s.dna.user_sub_tab == DnaUserSubTab::VoiceSignals,
                    |st: &mut WatchmanState, _| st.dna.user_sub_tab = DnaUserSubTab::VoiceSignals,
                ),
                segment_button(
                    t,
                    "dna-user-sub-watchlist",
                    format!(
                        "Watchlist & Learning ({})",
                        s.dna.snapshot.dna_interests_holdings.len()
                            + s.dna.snapshot.dna_learning_map.len()
                    ),
                    s.dna.user_sub_tab == DnaUserSubTab::WatchlistLearning,
                    |st: &mut WatchmanState, _| {
                        st.dna.user_sub_tab = DnaUserSubTab::WatchlistLearning;
                    },
                ),
            ],
        ));

    let body = match s.dna.user_sub_tab {
        DnaUserSubTab::Identity => identity_helix_view(s, t, kit),
        DnaUserSubTab::Contacts => contacts::view(s, t, kit, overlays),
        DnaUserSubTab::VoiceSignals => tables::voice_signals_view(s, t),
        DnaUserSubTab::WatchlistLearning => tables::watchlist_learning_view(s, t, kit),
    };

    col().w_full().gap(14.0).child(sub_bar).child(body)
}

fn resolve_profile_field(s: &WatchmanState, key: &str) -> Option<String> {
    let raw = match key {
        "name" => s.profile.name_input.text.trim(),
        "place" => s.profile.place_input.text.trim(),
        "country" => s.profile.country_input.text.trim(),
        "dob" => s.profile.dob_input.text.trim(),
        "job" => s.profile.job_input.text.trim(),
        "interests" => s.profile.interests_input.text.trim(),
        _ => "",
    };
    if raw.is_empty() {
        None
    } else {
        Some(raw.to_string())
    }
}

fn identity_helix_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    // Build lookup map from live `dna_identity` rows in `dna.redb`
    let mut by_id: HashMap<String, &DnaIdentityRecord> = HashMap::new();
    for row in &s.dna.snapshot.dna_identity {
        if row.superseded_by.is_some() || row.value.trim().is_empty() {
            continue;
        }
        by_id.insert(row.field_id.trim().to_string(), row);
    }

    let mask_now = s.mask_emails && !s.dna.reveal_all;

    // Derived live People summary from `dna_relationships`
    let family_derived: Vec<String> = s
        .dna
        .snapshot
        .dna_relationships
        .iter()
        .filter(|r| {
            is_assigned_relation(&r.relation)
                && relation_category(&r.relation) == RelationshipCategory::Family
        })
        .map(|r| {
            let name = if mask_now {
                watchman_kit::mask_email(&r.display_name, true)
            } else {
                r.display_name.clone()
            };
            format!("{name} ({})", format_relation_label(&r.relation))
        })
        .collect();
    let friends_derived: Vec<String> = s
        .dna
        .snapshot
        .dna_relationships
        .iter()
        .filter(|r| {
            is_assigned_relation(&r.relation)
                && relation_category(&r.relation) == RelationshipCategory::Friends
        })
        .map(|r| {
            let name = if mask_now {
                watchman_kit::mask_email(&r.display_name, true)
            } else {
                r.display_name.clone()
            };
            format!("{name} ({})", format_relation_label(&r.relation))
        })
        .collect();

    let mut pairs: Vec<HelixPairItem> = Vec::with_capacity(32);
    let mut group_els: Vec<El> = Vec::new();

    for group in USER_DNA_GROUPS {
        let folded = s.dna.folded_groups.contains(group.id);
        let mut group_known = 0usize;
        let mut rows_col = col().w_full();

        for (f_idx, field) in group.fields.iter().enumerate() {
            let pair_idx = pairs.len();
            let full_id = format!("{}.{}", group.id, field.id);
            let engine_row = by_id
                .get(&full_id)
                .or_else(|| by_id.get(field.id))
                .copied();

            let (val_opt, source_lbl, locked, from_engine, engine_id) = if let Some(er) = engine_row
            {
                let src = er
                    .sources
                    .last()
                    .map(|sr| match sr.kind.as_str() {
                        "owner_edit" | "owner" => "Edited by you",
                        "chat_turn" => "Observed from chat",
                        "observer" => "Observed by DNA",
                        "relationships" => "Connected contacts",
                        _ => "dna.redb",
                    })
                    .unwrap_or("dna.redb");
                (
                    Some(er.value.trim().to_string()),
                    src,
                    er.locked_by_owner,
                    true,
                    er.field_id.clone(),
                )
            } else if full_id == "people.family" && !family_derived.is_empty() {
                (
                    Some(family_derived.join(", ")),
                    "Connected contacts",
                    false,
                    false,
                    full_id.clone(),
                )
            } else if full_id == "people.friends" && !friends_derived.is_empty() {
                (
                    Some(friends_derived.join(", ")),
                    "Connected contacts",
                    false,
                    false,
                    full_id.clone(),
                )
            } else if let Some(pk) = field.from_profile
                && let Some(pv) = resolve_profile_field(s, pk)
            {
                (
                    Some(pv),
                    "Your profile (Settings › Profile)",
                    false,
                    false,
                    full_id.clone(),
                )
            } else {
                (None, "", false, false, full_id.clone())
            };

            if val_opt.is_some() {
                group_known += 1;
            }
            pairs.push(HelixPairItem {
                label: field.label.to_string(),
                value: val_opt.clone(),
            });

            if folded {
                continue;
            }
            if f_idx > 0 {
                rows_col = rows_col.child(glass_divider(t));
            }

            let is_editing = s.dna.editing_identity_id.as_deref() == Some(full_id.as_str());
            let is_active = s.dna.active_pair_idx == Some(pair_idx);

            let full_id_edit = full_id.clone();
            let draft_seed = val_opt.clone().unwrap_or_default();
            let lock_id = engine_id.clone();
            let del_id = engine_id.clone();
            let save_id = engine_id.clone();
            let grp_id = group.id.to_string();

            let mut field_row = col()
                .key(format!("dna-idfield-{}", full_id))
                .w_full()
                .px(12.0)
                .py(8.0)
                .gap(5.0)
                .fill(if is_active {
                    t.selection_subtle
                } else {
                    rune::Color::TRANSPARENT
                })
                .on_press(move |st: &mut WatchmanState| {
                    st.dna.active_pair_idx = Some(pair_idx);
                })
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .grow(1.0)
                                .min_w(0.0)
                                .center_y()
                                .gap(8.0)
                                .child(
                                    el().size(8.0, 8.0)
                                        .radius(4.0)
                                        .fill(if val_opt.is_some() {
                                            t.accent
                                        } else {
                                            t.stroke_strong
                                        }),
                                )
                                .child(
                                    text(field.label)
                                        .font(typo::body_medium())
                                        .color(t.content),
                                )
                                .children(locked.then(|| badge(t, "Locked", t.accent))),
                        )
                        .child(
                            row()
                                .center_y()
                                .gap(4.0)
                                .child(icon_button(
                                    t,
                                    format!("dna-fedit-{}", full_id),
                                    &ic::PENCIL,
                                    "Edit field in dna.redb",
                                    24.0,
                                    is_editing,
                                    false,
                                    move |st: &mut WatchmanState| {
                                        st.dna.active_pair_idx = Some(pair_idx);
                                        st.dna.editing_identity_id = Some(full_id_edit.clone());
                                        st.dna.identity_draft = TextEdit::new(&draft_seed);
                                    },
                                ))
                                .children(from_engine.then(|| {
                                    icon_button(
                                        t,
                                        format!("dna-flock-{}", full_id),
                                        &ic::LOCK,
                                        if locked {
                                            "Unlock field"
                                        } else {
                                            "Lock against observer overwrites"
                                        },
                                        24.0,
                                        locked,
                                        false,
                                        move |st: &mut WatchmanState| {
                                            st.toggle_dna_entry_lock(
                                                "dna_identity",
                                                lock_id.clone(),
                                                locked,
                                            );
                                        },
                                    )
                                }))
                                .children(from_engine.then(|| {
                                    icon_button(
                                        t,
                                        format!("dna-fdel-{}", full_id),
                                        &ic::TRASH2,
                                        "Delete from dna.redb",
                                        24.0,
                                        false,
                                        false,
                                        move |st: &mut WatchmanState| {
                                            st.delete_dna_entry_action(
                                                "dna_identity",
                                                del_id.clone(),
                                            );
                                        },
                                    )
                                })),
                        ),
                );

            if is_editing {
                field_row = field_row.child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-idfield-draft-in",
                            &s.dna.identity_draft,
                            format!("Enter {}", field.label),
                            None,
                            |st: &mut WatchmanState| &mut st.dna.identity_draft,
                        )))
                        .child(button(
                            t,
                            "dna-field-save",
                            "Save",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                let v = st.dna.identity_draft.text.clone();
                                st.save_dna_identity_field(save_id.clone(), grp_id.clone(), v);
                            },
                        ))
                        .child(icon_button(
                            t,
                            "dna-field-cancel",
                            &ic::CLOSE,
                            "Cancel",
                            24.0,
                            false,
                            false,
                            |st: &mut WatchmanState| st.dna.editing_identity_id = None,
                        )),
                );
            } else if let Some(ref v) = val_opt {
                field_row = field_row
                    .child(
                        text(if mask_now { "••••••••••••" } else { v.as_str() })
                            .font(typo::small())
                            .color(t.content_secondary)
                            .wrap(),
                    )
                    .child(
                        text(source_lbl)
                            .font(typo::badge())
                            .color(t.content_faint),
                    );
            } else {
                field_row = field_row.child(
                    text("not known yet")
                        .font(typo::small())
                        .color(t.content_faint),
                );
            }

            rows_col = rows_col.child(field_row);
        }

        let gid_toggle = group.id.to_string();
        let header = row()
            .key(format!("dna-grp-toggle-{}", group.id))
            .role("button")
            .w_full()
            .px(12.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                if !st.dna.folded_groups.remove(&gid_toggle) {
                    st.dna.folded_groups.insert(gid_toggle.clone());
                }
            })
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(
                        t,
                        if folded {
                            &ic::CHEVRON_RIGHT
                        } else {
                            &ic::CHEVRON_DOWN
                        },
                        13.0,
                        t.content_faint,
                    ))
                    .child(
                        text(group.label)
                            .font(typo::label())
                            .color(t.content),
                    ),
            )
            .child(
                text(format!("{group_known} of {}", group.fields.len()))
                    .font(typo::badge())
                    .color(if group_known > 0 {
                        t.accent
                    } else {
                        t.content_faint
                    }),
            );

        let mut card_inner = col().w_full().child(header);
        if !folded {
            card_inner = card_inner.child(glass_divider(t)).child(rows_col);
        }
        group_els.push(glass_card(t, card_inner));
    }

    let known_total = pairs.iter().filter(|p| p.value.is_some()).count();
    let pct = if pairs.is_empty() {
        0
    } else {
        (known_total * 100) / pairs.len()
    };

    let summary_bar = row()
        .w_full()
        .center_y()
        .gap(10.0)
        .child(badge(t, format!("{pct}% complete"), t.accent))
        .child(
            text(format!(
                "{known_total} of {} identity fields known · stored in Inmem redb graph",
                pairs.len()
            ))
            .font(typo::small())
            .color(t.content_muted),
        );

    let mut groups_col = col().grow(1.0).min_w(0.0).gap(10.0);
    for g in group_els {
        groups_col = groups_col.child(g);
    }

    col()
        .key("dna-user-panel-identity")
        .w_full()
        .gap(12.0)
        .child(summary_bar)
        .child(
            row()
                .w_full()
                .gap(16.0)
                .items_start()
                .child(helix_3d_panel(s, t, &pairs))
                .child(groups_col),
        )
}
