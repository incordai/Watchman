//! Settings › Team — exact 1:1 port of `TeamSettingsPage.tsx`, `TeamPage.tsx`,
//! `TeamDetail.tsx`, `TeamDevices.tsx`, and `MergePanel.tsx` wired to real `inmem` HTTP APIs.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{P2pBindingRecord, TeamRecord};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_icon, glass_input,
    glass_modal, segment_button, segmented_tray, settings_group, settings_row, settings_tabs,
    status_dot, toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{TeamSettingsTab, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tabs = [
        SettingsTabDef {
            id: "teams",
            label: "Teams",
            icon: &ic::USERS,
            description: Some("Create and join teams, and manage the teams you own."),
        },
        SettingsTabDef {
            id: "owner-key",
            label: "Key",
            icon: &ic::KEY,
            description: Some("Seals what your agents ask you and what the proxy notes for you, so only your own devices can open it."),
        },
        SettingsTabDef {
            id: "device",
            label: "This device",
            icon: &ic::MONITOR,
            description: Some("How your teammates' machines know this one."),
        },
    ];

    let tab_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(settings_tabs(
            t,
            "team-set",
            &tabs,
            s.wp_pages.team_tab.id(),
            |st: &mut WatchmanState, id| {
                st.wp_pages.team_tab = TeamSettingsTab::from_id(id);
            },
        ))
        .child(button(
            t,
            "team-live-open-btn",
            if s.live.open && s.live.mode == watchman_engine::WatchmanLiveMode::Team {
                "Close Team Live"
            } else {
                "Start Team Live"
            },
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::VIDEO),
            None,
            Some("Open Watchman Team Live spatial stage"),
            |st: &mut WatchmanState| {
                if st.live.open && st.live.mode == watchman_engine::WatchmanLiveMode::Team {
                    st.close_watchman_live();
                } else {
                    let (tid, tname) = st
                        .wp_pages
                        .teams
                        .first()
                        .map(|tm| (tm.id.clone(), format!("{} · Live", tm.name)))
                        .unwrap_or_else(|| ("local".into(), "Team Live".into()));
                    st.live.teammates = st
                        .wp_pages
                        .team_detail_members
                        .iter()
                        .map(|m| {
                            let label = if m.user_id.trim().is_empty() {
                                "Member".to_string()
                            } else {
                                m.user_id.clone()
                            };
                            (m.user_id.clone(), label)
                        })
                        .collect();
                    st.open_watchman_live(
                        watchman_engine::WatchmanLiveMode::Team,
                        watchman_engine::team_live_room_id(&tid),
                        tname,
                    );
                }
            },
        ));

    let note_banner = s.wp_pages.team_note.as_ref().map(|msg| {
        glass_card(
            t,
            row()
                .w_full()
                .min_w(0.0)
                .padding(12.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::CHECK_CIRCLE, 14.0, t.sage))
                .child(text(msg.clone()).font(typo::small()).color(t.sage).grow(1.0).min_w(0.0).wrap()),
        )
    });

    let err_banner = s.wp_pages.team_error.as_ref().map(|msg| {
        glass_card(
            t,
            row()
                .w_full()
                .min_w(0.0)
                .padding(12.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::ALERT_TRIANGLE, 14.0, t.danger))
                .child(text(msg.clone()).font(typo::small()).color(t.danger).grow(1.0).min_w(0.0).wrap()),
        )
    });

    let body = match s.wp_pages.team_tab {
        TeamSettingsTab::Teams => el().key("team-tab-teams").w_full().min_w(0.0).child(teams_tab(s, t)),
        TeamSettingsTab::Key => el().key("team-tab-key").w_full().min_w(0.0).child(owner_key_tab(s, t, kit)),
        TeamSettingsTab::Device => el().key("team-tab-device").w_full().min_w(0.0).child(device_tab(s, t)),
    };

    if s.wp_pages.team_create_open {
        overlays.push(create_team_modal(s, t, kit));
    }
    if s.wp_pages.team_join_open {
        overlays.push(join_team_modal(s, t, kit));
    }
    if let Some(ref tid) = s.wp_pages.team_detail_id
        && let Some(team) = s.wp_pages.teams.iter().find(|x| &x.id == tid).cloned() {
            overlays.push(team_detail_modal(s, &team, t, kit));
        }

    let team_live_el = (s.live.open && s.live.mode == watchman_engine::WatchmanLiveMode::Team)
        .then(|| crate::pages::live_stage::inline_stage(s, t, kit));

    col()
        .key("settings-team")
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(tab_bar)
        .children(team_live_el)
        .children(note_banner)
        .children(err_banner)
        .child(body)
}

fn secret_copy_box(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: Option<&str>,
    value: &str,
    warning: Option<&str>,
) -> El {
    let val_copy = value.to_string();
    let k = key.into();
    let mut box_col = col()
        .key(k.clone())
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(6.0)
        .radius(8.0)
        .fill(t.selection_subtle)
        .border(t.hair, t.stroke);
    if let Some(lbl) = label {
        box_col = box_col.child(text(lbl.to_string()).font(typo::badge()).color(t.content_faint));
    }
    box_col = box_col.child(
        row()
            .w_full()
            .min_w(0.0)
            .center_y()
            .gap(8.0)
            .child(
                text(if value.is_empty() { "—".into() } else { value.to_string() })
                    .font(typo::mono())
                    .color(t.content)
                    .grow(1.0)
                    .min_w(0.0)
                    .truncate(),
            )
            .child(button(
                t,
                format!("{k}-copy"),
                "Copy",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::COPY),
                None,
                None,
                move |st: &mut WatchmanState| {
                    let _ = watchman_engine::copy_to_clipboard(&val_copy);
                    st.push_notice(
                        watchman_kit::NoticeKind::Success,
                        "Copied to clipboard",
                        None,
                        Some("team"),
                    );
                },
            )),
    );
    if let Some(warn) = warning {
        box_col = box_col.child(text(warn.to_string()).font(typo::small()).color(t.skill).wrap());
    }
    box_col
}

fn teams_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let action_row = row().w_full().min_w(0.0).justify_end().child(
        wrap_row(8.0)
            .child(button(
                t,
                "team-refresh-btn",
                "Refresh",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                |st: &mut WatchmanState| st.refresh_team_settings_action(),
            ))
            .child(button(
                t,
                "team-join-open-btn",
                "Join a team",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::LINK2),
                None,
                None,
                |st: &mut WatchmanState| {
                    st.wp_pages.team_error = None;
                    if st.wp_pages.team_join_folder.text.is_empty() {
                        st.wp_pages.team_join_folder.text = st.current_project_cwd();
                    }
                    st.wp_pages.team_join_open = true;
                },
            ))
            .child(button(
                t,
                "team-create-open-btn",
                "Create team",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| {
                    st.wp_pages.team_error = None;
                    if st.wp_pages.team_create_folder.text.is_empty() {
                        st.wp_pages.team_create_folder.text = st.current_project_cwd();
                    }
                    st.wp_pages.team_create_open = true;
                },
            )),
    );

    let binding_for = |tid: &str| -> Option<&P2pBindingRecord> {
        s.wp_pages.bindings.bindings.iter().find(|b| b.team_id == tid)
    };
    let bound_count = s
        .wp_pages
        .teams
        .iter()
        .filter(|tm| binding_for(&tm.id).is_some_and(|b| !b.removed))
        .count();
    let total_teams = s.wp_pages.teams.len();
    let removed_names: Vec<&str> = s
        .wp_pages
        .teams
        .iter()
        .filter(|tm| binding_for(&tm.id).is_some_and(|b| b.removed))
        .map(|tm| tm.name.as_str())
        .collect();

    let status_detail = if s.wp_pages.p2p_off {
        "Not running on this device — nothing is syncing. Start the memory service with MEMORY_P2P_ENABLED=1.".to_string()
    } else if s.wp_pages.device_syncing.is_none() {
        "Click Refresh to check device sync status with your local Incord engine.".to_string()
    } else if !removed_names.is_empty() {
        format!(
            "Removed from {} by the team's owner. This device sends and receives nothing.",
            removed_names.join(", ")
        )
    } else if total_teams == 0 {
        "No teams yet.".to_string()
    } else if s.wp_pages.device_syncing == Some(false) && bound_count > 0 {
        "Bound here, but no teammate has confirmed this device yet — syncs once one is reachable.".to_string()
    } else if bound_count < total_teams {
        format!(
            "{} of {} not syncing here yet. Open a team below and bind a local folder.",
            total_teams - bound_count,
            total_teams
        )
    } else {
        "Every team is bound to a folder here, and this machine is in touch with the team.".to_string()
    };

    let syncing_on = s.wp_pages.device_syncing == Some(true);
    let dot_col = if syncing_on {
        t.sage
    } else if s.wp_pages.p2p_off {
        t.danger
    } else {
        t.content_faint
    };

    let sync_card = settings_group(
        t,
        Some("Device sync"),
        vec![
            row()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(12.0)
                .child(el().pt(5.0).child(status_dot(dot_col, 8.0, None)))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(
                            row()
                                .center_y()
                                .gap(8.0)
                                .child(
                                    text(if syncing_on { "On" } else { "Off" })
                                        .font(typo::body_medium())
                                        .color(t.content),
                                )
                                .child(
                                    text(format!("{bound_count}/{total_teams} syncing"))
                                        .font(typo::small())
                                        .color(t.content_muted),
                                ),
                        )
                        .child(
                            text(status_detail)
                                .font(typo::small())
                                .color(t.content_secondary)
                                .w_full()
                                .wrap(),
                        ),
                ),
        ],
    );

    let team_rows: Vec<El> = if !s.wp_pages.teams_loaded {
        vec![
            col().w_full().padding(14.0).child(
                text("Click Refresh to load teams from your local Incord engine.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        ]
    } else if s.wp_pages.teams.is_empty() {
        vec![
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .gap(10.0)
                .child(glass_icon(t, &ic::USERS, 16.0, t.content_faint))
                .child(
                    text(if s.wp_pages.teams_failed {
                        "Teams unavailable — make sure Incord is running and this machine is signed in."
                    } else {
                        "No teams yet — create one, or join with the values an owner sent you."
                    })
                    .font(typo::small())
                    .color(t.content_muted)
                    .grow(1.0)
                    .min_w(0.0)
                    .wrap(),
                ),
        ]
    } else {
        s.wp_pages
            .teams
            .iter()
            .map(|tm| {
                let b = binding_for(&tm.id);
                let synced = b.is_some_and(|x| !x.removed);
                let subtitle = if b.is_some_and(|x| x.removed) {
                    "Removed from this team by its owner".to_string()
                } else if let Some(bind) = b {
                    format!("Syncing on this device · {}", bind.folder)
                } else {
                    "Not bound to a folder here".to_string()
                };
                let role_lbl = match tm.role.as_str() {
                    "viewer" => "read-only",
                    "" => "member",
                    other => other,
                };
                let tid = tm.id.clone();
                settings_row(
                    t,
                    tm.name.clone(),
                    Some(subtitle.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(
                            t,
                            if synced { "synced" } else { "not synced" },
                            if synced { t.sage } else { t.content_muted },
                        ))
                        .child(badge(
                            t,
                            role_lbl,
                            if tm.role == "owner" { t.accent } else { t.content_secondary },
                        ))
                        .child(button(
                            t,
                            format!("team-open-{}", tm.id),
                            "Manage",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| st.open_team_detail_action(tid.clone()),
                        )),
                )
            })
            .collect()
    };

    let teams_card = settings_group(t, Some("Your teams"), team_rows);

    let orphans: Vec<&P2pBindingRecord> = s
        .wp_pages
        .bindings
        .bindings
        .iter()
        .filter(|b| !s.wp_pages.teams.iter().any(|tm| tm.id == b.team_id))
        .collect();

    let orphan_card = (!orphans.is_empty()).then(|| {
        let rows: Vec<El> = orphans
            .into_iter()
            .map(|b| {
                let tid_key = b.team_id.clone();
                let tid_stop = b.team_id.clone();
                let shown_key = s.wp_pages.team_orphan_keys.get(&b.team_id).cloned().unwrap_or_default();
                let short_id = if b.team_id.len() > 12 {
                    format!("{}…", &b.team_id[..12])
                } else {
                    b.team_id.clone()
                };
                let mut item = col().w_full().min_w(0.0).padding(12.0).gap(8.0).child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(text(short_id).font(typo::mono()).color(t.content))
                        .children(b.has_key.then(|| badge(t, "holds the key", t.sage)))
                        .children(b.removed.then(|| badge(t, "removed by owner", t.skill)))
                        .child(
                            text(b.folder.clone())
                                .font(typo::small())
                                .color(t.content_muted)
                                .grow(1.0)
                                .min_w(0.0)
                                .truncate(),
                        )
                        .children(b.has_key.then(|| {
                            let has_shown = !shown_key.is_empty();
                            button(
                                t,
                                format!("team-orphan-key-{}", b.team_id),
                                if has_shown { "Hide key" } else { "Show team key" },
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    if st
                                        .wp_pages
                                        .team_orphan_keys
                                        .get(&tid_key)
                                        .is_some_and(|k| !k.is_empty())
                                    {
                                        st.wp_pages.team_orphan_keys.remove(&tid_key);
                                    } else if let Ok(k) = watchman_engine::reveal_p2p_team_key_live(&tid_key) {
                                        st.wp_pages.team_orphan_keys.insert(tid_key.clone(), k);
                                    }
                                },
                            )
                        }))
                        .child(button(
                            t,
                            format!("team-orphan-stop-{}", b.team_id),
                            "Stop syncing",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| st.team_detail_unbind_action(tid_stop.clone()),
                        )),
                );
                if !shown_key.is_empty() {
                    item = item.child(secret_copy_box(
                        t,
                        format!("team-orphan-secret-{}", b.team_id),
                        None,
                        &shown_key,
                        Some("Anyone with this key can read the team's memory."),
                    ));
                }
                item
            })
            .collect();
        settings_group(t, Some("Syncing on this device"), rows)
    });

    col()
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(action_row)
        .child(sync_card)
        .child(teams_card)
        .children(orphan_card)
}

fn owner_key_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = match &s.wp_pages.owner_key {
        None => vec![settings_row(
            t,
            "Owner key status",
            Some(if s.wp_pages.owner_key_failed {
                "Not available — check that Incord memory engine is running."
            } else {
                "Click Refresh to read your owner key from the local engine."
            }),
            button(
                t,
                "team-owner-key-refresh",
                "Refresh",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                |st: &mut WatchmanState| st.refresh_team_settings_action(),
            ),
        )],
        Some(ok) if ok.has_key => {
            let mut list = vec![settings_row(
                t,
                "Owner key",
                Some(if ok.withheld.is_empty() {
                    "Held on this device."
                } else {
                    ok.withheld.as_str()
                }),
                if ok.withheld.is_empty() {
                    button(
                        t,
                        "team-owner-key-toggle",
                        if s.wp_pages.show_owner_key {
                            "Hide key"
                        } else {
                            "Show key to pair another device"
                        },
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(if s.wp_pages.show_owner_key { &ic::EYE_OFF } else { &ic::EYE }),
                        None,
                        None,
                        |st: &mut WatchmanState| {
                            st.wp_pages.show_owner_key = !st.wp_pages.show_owner_key;
                        },
                    )
                } else {
                    badge(t, "Withheld", t.skill)
                },
            )];
            if s.wp_pages.show_owner_key && !ok.key.is_empty() {
                list.push(col().w_full().padding(14.0).child(secret_copy_box(
                    t,
                    "team-owner-key-secret",
                    Some("Owner key"),
                    &ok.key,
                    Some("Whoever holds this key can read and answer what your agents ask you. Only carry it to your own devices."),
                )));
            }
            list
        }
        Some(_) => vec![
            settings_row(
                t,
                "No owner key on this device",
                Some("Create one if this is your first device. If another device already has one, paste it below."),
                button(
                    t,
                    "team-owner-key-mint",
                    "Create my owner key",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::KEY),
                    None,
                    None,
                    |st: &mut WatchmanState| st.team_mint_owner_key_action(),
                ),
            ),
            col().w_full().min_w(0.0).padding(14.0).gap(8.0).child(
                text("Use the key from your other device")
                    .font(typo::label())
                    .color(t.content),
            ).child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "team-owner-key-paste",
                        &s.wp_pages.owner_key_paste,
                        "Paste your owner key",
                        Some(&ic::KEY),
                        |st: &mut WatchmanState| &mut st.wp_pages.owner_key_paste,
                    )))
                    .child(button(
                        t,
                        "team-owner-key-adopt",
                        "Use this key",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.team_adopt_owner_key_action(),
                    )),
            ),
        ],
    };

    settings_group(t, Some("Your owner key"), rows)
}

fn device_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut rows = Vec::new();
    if !s.wp_pages.bindings_loaded || s.wp_pages.p2p_off {
        rows.push(settings_row(
            t,
            "Device sync identity",
            Some(if s.wp_pages.p2p_off {
                "Not available — start the memory service with MEMORY_P2P_ENABLED=1."
            } else {
                "Click Refresh to inspect this device's P2P node and member IDs."
            }),
            button(
                t,
                "team-device-refresh",
                "Refresh",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                |st: &mut WatchmanState| st.refresh_team_settings_action(),
            ),
        ));
    } else {
        rows.push(
            col().w_full().min_w(0.0).padding(14.0).gap(10.0)
                .child(secret_copy_box(
                    t,
                    "team-device-node-id",
                    Some("Device id"),
                    &s.wp_pages.bindings.node_id,
                    None,
                ))
                .child(secret_copy_box(
                    t,
                    "team-device-member-id",
                    Some("Member id"),
                    &s.wp_pages.bindings.member_id,
                    None,
                )),
        );
    }

    settings_group(t, Some("This device"), rows)
}

fn create_team_modal(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let quick_folders = wrap_row(6.0).children(s.engine.projects.iter().take(4).map(|p| {
        let p_path = p.path.clone();
        button(
            t,
            format!("team-cr-proj-{}", p.name),
            p.name.clone(),
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::FOLDER),
            None,
            None,
            move |st: &mut WatchmanState| {
                st.wp_pages.team_create_folder.text = p_path.clone();
            },
        )
    }));

    let body = col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(glass_input(
            t,
            kit,
            "team-create-name-in",
            &s.wp_pages.team_create_name,
            "Team name",
            Some(&ic::USERS),
            |st: &mut WatchmanState| &mut st.wp_pages.team_create_name,
        ))
        .child(glass_input(
            t,
            kit,
            "team-create-folder-in",
            &s.wp_pages.team_create_folder,
            "Local folder this team shares (e.g. D:\\Projects\\app)",
            Some(&ic::FOLDER),
            |st: &mut WatchmanState| &mut st.wp_pages.team_create_folder,
        ))
        .child(quick_folders);

    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "team-create-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wp_pages.team_create_open = false,
        ))
        .child(button(
            t,
            "team-create-submit",
            "Create team",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::PLUS),
            None,
            None,
            |st: &mut WatchmanState| st.team_create_submit_action(),
        ));

    glass_modal(
        "team-create-modal",
        t,
        "Create a team",
        Some("Creating the team binds it and generates the team key here — you are the owner."),
        500.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.wp_pages.team_create_open = false,
    )
}

fn join_team_modal(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(glass_input(
            t,
            kit,
            "team-join-id-in",
            &s.wp_pages.team_join_id,
            "Team ID (team-…)",
            None,
            |st: &mut WatchmanState| &mut st.wp_pages.team_join_id,
        ))
        .child(glass_input(
            t,
            kit,
            "team-join-key-in",
            &s.wp_pages.team_join_key,
            "Team key (44 characters, ends in =)",
            Some(&ic::KEY),
            |st: &mut WatchmanState| &mut st.wp_pages.team_join_key,
        ))
        .child(glass_input(
            t,
            kit,
            "team-join-owner-in",
            &s.wp_pages.team_join_owner,
            "Owner key (optional, 64 hex characters)",
            Some(&ic::SHIELD),
            |st: &mut WatchmanState| &mut st.wp_pages.team_join_owner,
        ))
        .child(
            row()
                .w_full()
                .center_y()
                .gap(6.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "team-join-folder-in",
                    &s.wp_pages.team_join_folder,
                    "Folder this machine shares",
                    Some(&ic::FOLDER),
                    |st: &mut WatchmanState| &mut st.wp_pages.team_join_folder,
                )))
                .child(button(
                    t,
                    "team-join-folder-browse",
                    "Browse…",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::FOLDER_OPEN),
                    None,
                    Some("Choose local folder"),
                    |st: &mut WatchmanState| {
                        if let Some(p) = watchman_engine::pick_folder_dialog("Choose local folder to share") {
                            st.wp_pages.team_join_folder = rune::TextEdit::new(p);
                        }
                    },
                )),
        )
        .child(row().w_full().justify_end().child(button(
            t,
            "team-join-direct-btn",
            "Join and sync",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            |st: &mut WatchmanState| st.team_join_direct_action(),
        )))
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(
            row().w_full().center_y().justify_between().child(
                text("I have an invitation code instead (cloud teams)")
                    .font(typo::small())
                    .color(t.content_secondary),
            ).child(button(
                t,
                "team-join-codes-toggle",
                if s.wp_pages.team_join_codes_open { "Hide" } else { "Enter code" },
                ButtonKind::Ghost,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.wp_pages.team_join_codes_open = !st.wp_pages.team_join_codes_open;
                },
            )),
        );

    if s.wp_pages.team_join_codes_open {
        body = body
            .child(glass_input(
                t,
                kit,
                "team-join-crew-in",
                &s.wp_pages.team_join_crew_code,
                "Crew invitation code",
                None,
                |st: &mut WatchmanState| &mut st.wp_pages.team_join_crew_code,
            ))
            .child(glass_input(
                t,
                kit,
                "team-join-owner-code-in",
                &s.wp_pages.team_join_owner_code,
                "Owner pairing code",
                None,
                |st: &mut WatchmanState| &mut st.wp_pages.team_join_owner_code,
            ))
            .child(row().w_full().justify_end().child(button(
                t,
                "team-join-redeem-btn",
                "Redeem code",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.team_join_codes_action(),
            )));
    }

    glass_modal(
        "team-join-modal",
        t,
        "Join a team",
        Some("Paste the three values the owner sent you and pick the folder this machine shares."),
        520.0,
        body,
        Some(row().w_full().justify_end().child(button(
            t,
            "team-join-close",
            "Close",
            ButtonKind::Ghost,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wp_pages.team_join_open = false,
        ))),
        |st: &mut WatchmanState| st.wp_pages.team_join_open = false,
    )
}

fn team_detail_modal(s: &WatchmanState, team: &TeamRecord, t: &WatchmanTheme, kit: &Kit) -> El {
    let is_owner = team.role == "owner";
    let binding = s
        .wp_pages
        .bindings
        .bindings
        .iter()
        .find(|b| b.team_id == team.id)
        .cloned();
    let bound = binding.as_ref().is_some_and(|b| !b.removed);
    let tid = team.id.clone();

    let mut content = col().w_full().min_w(0.0).gap(14.0);

    if let Some(ref msg) = s.wp_pages.team_detail_notice {
        content = content.child(
            col()
                .w_full()
                .padding(10.0)
                .radius(8.0)
                .fill(t.accent.alpha(0.10))
                .border(t.hair, t.accent.alpha(0.32))
                .child(text(msg.clone()).font(typo::small()).color(t.content).wrap()),
        );
    }

    // 1. Invite card (Owner)
    if is_owner {
        let tid_inv = tid.clone();
        let tid_pair = tid.clone();
        let tid_add = tid.clone();
        let mut inv_rows = vec![
            settings_row(
                t,
                "Invitation code",
                Some("For up to 3 people, valid 7 days. Includes the team key once a folder is bound."),
                button(
                    t,
                    "team-det-invite-btn",
                    "Create invite code",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.team_detail_make_invite_action(tid_inv.clone(), false),
                ),
            ),
        ];
        if !s.wp_pages.team_detail_invite.is_empty() {
            inv_rows.push(col().w_full().padding(10.0).child(secret_copy_box(
                t,
                "team-det-invite-box",
                None,
                &s.wp_pages.team_detail_invite,
                Some("Anyone with this code can join and read the team's memory."),
            )));
        }
        inv_rows.push(settings_row(
            t,
            "Your own devices",
            Some("Pair another device of yours so it can approve agent guards. Valid 1 hour."),
            button(
                t,
                "team-det-pair-btn",
                "Pair an owner device",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.team_detail_make_invite_action(tid_pair.clone(), true),
            ),
        ));
        if !s.wp_pages.team_detail_owner_code.is_empty() {
            inv_rows.push(col().w_full().padding(10.0).child(secret_copy_box(
                t,
                "team-det-owner-code-box",
                None,
                &s.wp_pages.team_detail_owner_code,
                Some("Type into your own device — do not share with others."),
            )));
        }
        inv_rows.push(
            row()
                .w_full()
                .min_w(0.0)
                .padding(12.0)
                .center_y()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "team-det-email-in",
                    &s.wp_pages.team_detail_email,
                    "Add member by email (name@example.com)",
                    Some(&ic::MAIL),
                    |st: &mut WatchmanState| &mut st.wp_pages.team_detail_email,
                )))
                .child(button(
                    t,
                    "team-det-add-member-btn",
                    "Add",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.team_detail_add_member_action(tid_add.clone()),
                )),
        );
        content = content.child(settings_group(t, Some("Invite"), inv_rows));
    }

    // 2. Members card
    let member_rows: Vec<El> = if s.wp_pages.team_detail_members.is_empty() {
        vec![col().w_full().padding(12.0).child(
            text("No members listed.").font(typo::small()).color(t.content_muted),
        )]
    } else {
        s.wp_pages
            .team_detail_members
            .iter()
            .map(|m| {
                let role_lbl = if m.role == "viewer" { "read-only" } else if m.role.is_empty() { "member" } else { m.role.as_str() };
                let label = if m.email.is_empty() { m.user_id.clone() } else { m.email.clone() };
                let tid_r = tid.clone();
                let uid_r = m.user_id.clone();
                let next_role: &'static str = if m.role == "viewer" { "member" } else { "viewer" };
                let tid_d = tid.clone();
                let uid_d = m.user_id.clone();
                settings_row(
                    t,
                    label,
                    None,
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, role_lbl, if m.role == "owner" { t.accent } else { t.content_muted }))
                        .children((is_owner && m.role != "owner").then(|| {
                            button(
                                t,
                                format!("team-mem-role-{}", m.user_id),
                                if m.role == "viewer" { "Allow writing" } else { "Make read-only" },
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.team_detail_set_role_action(tid_r.clone(), uid_r.clone(), next_role);
                                },
                            )
                        }))
                        .children((is_owner && m.role != "owner").then(|| {
                            button(
                                t,
                                format!("team-mem-rm-{}", m.user_id),
                                "Remove",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.team_detail_remove_member_action(tid_d.clone(), uid_d.clone());
                                },
                            )
                        })),
                )
            })
            .collect()
    };
    content = content.child(settings_group(t, Some("Members"), member_rows));

    // 3. Sync on this device
    let sync_rows: Vec<El> = if s.wp_pages.p2p_off {
        vec![col().w_full().padding(12.0).child(
            text("Not running here — start the memory service with MEMORY_P2P_ENABLED.")
                .font(typo::small())
                .color(t.content_muted),
        )]
    } else if let Some(ref b) = binding {
        let tid_rev = tid.clone();
        let tid_rot = tid.clone();
        let tid_unb = tid.clone();
        let folder_open = b.folder.clone();
        let mut list = vec![settings_row(
            t,
            "Syncing from",
            Some(b.folder.as_str()),
            button(
                t,
                "team-det-open-folder",
                "Open folder",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::FOLDER_OPEN),
                None,
                None,
                move |_: &mut WatchmanState| {
                    let _ = watchman_engine::open_folder_in_explorer(&folder_open);
                },
            ),
        )];
        if b.has_key && !s.wp_pages.team_detail_revealed_key.is_empty() {
            let all_three = format!(
                "Team ID: {}\nTeam key: {}\nOwner key: {}",
                team.id, s.wp_pages.team_detail_revealed_key, team.owner_id
            );
            list.push(
                col().w_full().padding(12.0).gap(8.0)
                    .child(secret_copy_box(t, "team-det-tid-box", Some("Team ID"), &team.id, None))
                    .child(secret_copy_box(t, "team-det-tkey-box", Some("Team key"), &s.wp_pages.team_detail_revealed_key, Some("Anyone with this key can read the team's memory.")))
                    .child(secret_copy_box(t, "team-det-okey-box", Some("Owner key"), &team.owner_id, None))
                    .child(button(
                        t,
                        "team-det-copy-all-three",
                        "Copy all three",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::COPY),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            let _ = watchman_engine::copy_to_clipboard(&all_three);
                            st.wp_pages.team_detail_notice = Some("Copied all three values.".into());
                        },
                    )),
            );
        }
        list.push(col().w_full().padding(12.0).child(
            wrap_row(8.0)
                .children(b.has_key.then(|| {
                    button(
                        t,
                        "team-det-reveal-btn",
                        if s.wp_pages.team_detail_revealed_key.is_empty() {
                            "Show what to send a teammate"
                        } else {
                            "Hide"
                        },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.team_detail_toggle_reveal_key_action(tid_rev.clone()),
                    )
                }))
                .children((b.has_key && is_owner).then(|| {
                    button(
                        t,
                        "team-det-rotate-btn",
                        "Replace team key",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.team_detail_rotate_key_action(tid_rot.clone()),
                    )
                }))
                .child(button(
                    t,
                    "team-det-unbind-btn",
                    "Stop syncing",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.team_detail_unbind_action(tid_unb.clone()),
                )),
        ));
        list
    } else {
        let tid_bind = tid.clone();
        vec![
            col().w_full().min_w(0.0).padding(12.0).gap(8.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "team-det-bind-folder-in",
                            &s.wp_pages.team_detail_bind_folder,
                            "Local folder path to sync",
                            Some(&ic::FOLDER),
                            |st: &mut WatchmanState| &mut st.wp_pages.team_detail_bind_folder,
                        )))
                        .child(button(
                            t,
                            "team-det-bind-browse",
                            "Browse…",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::FOLDER_OPEN),
                            None,
                            Some("Choose local folder"),
                            |st: &mut WatchmanState| {
                                if let Some(p) = watchman_engine::pick_folder_dialog("Choose local folder to share") {
                                    st.wp_pages.team_detail_bind_folder = rune::TextEdit::new(p);
                                }
                            },
                        )),
                )
                .children((!is_owner).then(|| {
                    glass_input(
                        t,
                        kit,
                        "team-det-bind-key-in",
                        &s.wp_pages.team_detail_bind_key,
                        "Team key (paste the one a member shared)",
                        Some(&ic::KEY),
                        |st: &mut WatchmanState| &mut st.wp_pages.team_detail_bind_key,
                    )
                }))
                .child(button(
                    t,
                    "team-det-bind-btn",
                    if is_owner { "Bind folder + generate key" } else { "Bind folder" },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.team_detail_bind_folder_action(tid_bind.clone(), is_owner),
                )),
        ]
    };
    content = content.child(settings_group(t, Some("Sync on this device"), sync_rows));

    // 4. Grants card (Owner & Bound)
    if is_owner
        && let Some(ref b) = binding {
            let g = b.grants.unwrap_or(watchman_engine::TeamGrantsRecord {
                chat: true,
                memory: true,
                decisions: false,
            });
            let tid_gm = tid.clone();
            let tid_gc = tid.clone();
            let pinned = g.decisions || s.wp_pages.owner_channel_pinned == team.id;
            let next_m = !g.memory;
            let next_c = !g.chat;
            let mut grows = vec![
                settings_row(
                    t,
                    "Team memory",
                    Some("Conversations and code the team shares."),
                    toggle(t, "team-grant-mem", "Team memory", g.memory, move |st: &mut WatchmanState, _| {
                        st.team_detail_set_grant_action(tid_gm.clone(), Some(next_m), None);
                    }),
                ),
                settings_row(
                    t,
                    "Crew chat",
                    Some("Messages between the team's members."),
                    toggle(t, "team-grant-chat", "Crew chat", g.chat, move |st: &mut WatchmanState, _| {
                        st.team_detail_set_grant_action(tid_gc.clone(), None, Some(next_c));
                    }),
                ),
            ];
            if pinned {
                grows.push(settings_row(
                    t,
                    "Pinned approvals",
                    Some("This key is still pinned to carry your approvals from before your owner key existed."),
                    button(
                        t,
                        "team-unpin-decisions-btn",
                        "Unpin this key",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.team_detail_unpin_decisions_action(),
                    ),
                ));
            }
            content = content.child(settings_group(t, Some("What this key carries"), grows));
        }

    // 5. Code versions & merge (`MergePanel.tsx`)
    if binding.is_some() && !s.wp_pages.p2p_off {
        let policy = s
            .wp_pages
            .team_detail_merge_state
            .as_ref()
            .map(|ms| ms.policy.as_str())
            .unwrap_or("owner");
        let tid_p1 = tid.clone();
        let tid_p2 = tid.clone();
        let mut mrows = Vec::new();
        if is_owner {
            mrows.push(settings_row(
                t,
                "Merge policy",
                Some("Who may merge competing versions of a function."),
                segmented_tray(
                    t,
                    vec![
                        segment_button(t, "team-mp-owner", "Just me", policy == "owner", move |st: &mut WatchmanState, _| {
                            st.team_detail_set_merge_policy_action(tid_p1.clone(), "owner");
                        }),
                        segment_button(t, "team-mp-all", "All members", policy == "all", move |st: &mut WatchmanState, _| {
                            st.team_detail_set_merge_policy_action(tid_p2.clone(), "all");
                        }),
                    ],
                ),
            ));
        }
        if s.wp_pages.team_detail_candidates.is_empty() {
            mrows.push(col().w_full().padding(12.0).child(
                text("No files have competing versions right now.").font(typo::small()).color(t.content_muted),
            ));
        } else {
            for c in &s.wp_pages.team_detail_candidates {
                mrows.push(settings_row(
                    t,
                    c.file.clone(),
                    None,
                    badge(t, format!("{} conflict(s)", c.versions), t.skill),
                ));
            }
        }
        if let Some(ref ms) = s.wp_pages.team_detail_merge_state {
            for p in ms.proposals.iter().filter(|p| !p.effective) {
                let tid_app = tid.clone();
                let pid = p.id.clone();
                mrows.push(settings_row(
                    t,
                    format!("Pending merge: {}", p.file),
                    Some("Waiting for member approvals"),
                    button(
                        t,
                        format!("team-merge-app-{}", p.id),
                        "Approve",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::GIT_MERGE),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.team_detail_approve_merge_action(tid_app.clone(), pid.clone()),
                    ),
                ));
            }
        }
        content = content.child(settings_group(t, Some("Code versions & merge"), mrows));
    }

    // 5b. Team Chat (`TeamChat.tsx` 1:1 — P2P encrypted crew channel)
    if binding.is_some() && !s.wp_pages.p2p_off {
        let tid_ref = tid.clone();
        let tid_send = tid.clone();
        let mut msg_list = col()
            .key("team-chat-feed")
            .w_full()
            .max_h(160.0)
            .scroll(ScrollSpec::default())
            .gap(6.0);
        if s.wp_pages.team_detail_chat_messages.is_empty() {
            msg_list = msg_list.child(
                text("No crew messages yet. Say hello to your teammates syncing this folder.")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        } else {
            for (idx, msg) in s.wp_pages.team_detail_chat_messages.iter().enumerate() {
                let who = if msg.author.trim().is_empty() {
                    let prefix: String = msg.author_device.chars().take(10).collect();
                    if msg.author_device.chars().count() > 10 {
                        format!("{prefix}…")
                    } else if !prefix.is_empty() {
                        prefix
                    } else {
                        "Teammate".to_string()
                    }
                } else {
                    msg.author.clone()
                };
                msg_list = msg_list.child(
                    col()
                        .key(format!("team-chat-msg-{idx}-{}", msg.id))
                        .w_full()
                        .padding(8.0)
                        .gap(2.0)
                        .radius(6.0)
                        .fill(t.content.alpha(0.04))
                        .child(text(who).font(typo::small()).color(t.accent))
                        .child(text(msg.text.clone()).font(typo::small()).color(t.content).wrap()),
                );
            }
        }
        let chat_block = col()
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        text(format!("{} message(s)", s.wp_pages.team_detail_chat_messages.len()))
                            .font(typo::small())
                            .color(t.content_muted),
                    )
                    .child(button(
                        t,
                        "team-chat-refresh-btn",
                        "Refresh",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.refresh_team_chat_action(&tid_ref),
                    )),
            )
            .child(msg_list)
            .children(s.wp_pages.team_detail_chat_err.as_ref().map(|err| {
                text(err.clone()).font(typo::small()).color(t.danger).wrap()
            }))
            .child(
                row()
                    .w_full()
                    .gap(6.0)
                    .center_y()
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "team-chat-input",
                        &s.wp_pages.team_detail_chat_in,
                        "Send a message to this team…",
                        Some(&ic::MESSAGE_SQUARE),
                        |st: &mut WatchmanState| &mut st.wp_pages.team_detail_chat_in,
                    )))
                    .child(button(
                        t,
                        "team-chat-send-btn",
                        if s.wp_pages.team_detail_chat_busy { "Sending…" } else { "Send" },
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.send_team_chat_message_action(tid_send.clone()),
                    )),
            );
        content = content.child(settings_group(t, Some("Team chat"), vec![chat_block]));
    }

    // 6. Devices (`TeamDevices.tsx`, owner only)
    if is_owner {
        let tid_stop_all = tid.clone();
        let mut drows = vec![settings_row(
            t,
            "All team devices",
            Some("Every machine syncing this team. Removing one stops it at once."),
            button(
                t,
                "team-dev-stop-all",
                "Stop sync on every device",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.team_detail_pause_device_action(tid_stop_all.clone(), String::new(), true),
            ),
        )];
        if let Some(ref ps) = s.wp_pages.team_detail_peers {
            if let Some(ref me) = ps.self_node {
                let short = if me.node_id.len() > 12 { format!("{}…", &me.node_id[..12]) } else { me.node_id.clone() };
                drows.push(settings_row(t, short, me.country.as_deref(), badge(t, "this machine", t.accent)));
            }
            for peer in &ps.peers {
                let short = if peer.node_id.len() > 12 { format!("{}…", &peer.node_id[..12]) } else { peer.node_id.clone() };
                let tid_p = tid.clone();
                let nid_p = peer.node_id.clone();
                let next_paused = !peer.paused;
                drows.push(settings_row(
                    t,
                    short,
                    peer.country.as_deref(),
                    row().center_y().gap(6.0)
                        .children(peer.paused.then(|| badge(t, "removed", t.skill)))
                        .child(button(
                            t,
                            format!("team-dev-act-{}", peer.node_id),
                            if peer.paused { "Allow again" } else { "Remove" },
                            if peer.paused { ButtonKind::Secondary } else { ButtonKind::Danger },
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.team_detail_pause_device_action(tid_p.clone(), nid_p.clone(), next_paused);
                            },
                        )),
                ));
            }
        }
        content = content.child(settings_group(t, Some("Devices"), drows));

        // 7. Delete team
        let tname = team.name.clone();
        let tid_del = tid.clone();
        if s.wp_pages.team_detail_delete_open {
            content = content.child(
                col().w_full().min_w(0.0).padding(12.0).gap(8.0).radius(8.0).fill(t.danger.alpha(0.08)).border(t.hair, t.danger.alpha(0.35))
                    .child(text(format!("Type \"{tname}\" to permanently delete this team:")).font(typo::small()).color(t.danger))
                    .child(glass_input(
                        t,
                        kit,
                        "team-det-del-confirm-in",
                        &s.wp_pages.team_detail_delete_in,
                        tname.clone(),
                        None,
                        |st: &mut WatchmanState| &mut st.wp_pages.team_detail_delete_in,
                    ))
                    .child(row().justify_end().gap(8.0)
                        .child(button(t, "team-det-del-cancel", "Cancel", ButtonKind::Secondary, ButtonSize::Xs, None, None, None, |st: &mut WatchmanState| st.wp_pages.team_detail_delete_open = false))
                        .child(button(t, "team-det-del-confirm", "Delete team", ButtonKind::Danger, ButtonSize::Xs, Some(&ic::TRASH2), None, None, move |st: &mut WatchmanState| st.team_detail_delete_action(tid_del.clone(), tname.clone())))),
            );
        } else {
            content = content.child(row().w_full().justify_end().child(button(
                t,
                "team-det-del-open",
                "Delete team",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                |st: &mut WatchmanState| st.wp_pages.team_detail_delete_open = true,
            )));
        }
    }

    let scroll_body = col()
        .w_full()
        .min_w(0.0)
        .max_h(520.0)
        .scroll(ScrollSpec::default())
        .child(content);

    let modal_sub = format!(
        "{} · {}",
        if team.role.is_empty() { "member" } else { team.role.as_str() },
        if bound { "syncing on this device" } else { "not syncing here" }
    );
    glass_modal(
        "team-detail-modal",
        t,
        team.name.clone(),
        Some(modal_sub.as_str()),
        620.0,
        scroll_body,
        Some(row().w_full().justify_end().child(button(
            t,
            "team-detail-close",
            "Close",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wp_pages.team_detail_id = None,
        ))),
        |st: &mut WatchmanState| st.wp_pages.team_detail_id = None,
    )
}
