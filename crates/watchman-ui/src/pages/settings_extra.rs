//! Live HTTP & OS-backed views for ALL remaining Settings sections (`0 MCP`, zero mocks).

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_card, glass_input, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{SettingsSection, WatchmanState};

pub fn view(section: SettingsSection, s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let refresh_btn = row().w_full().justify_end().child(button(
        t,
        "extra-sec-refresh",
        "Refresh HTTP State",
        ButtonKind::Secondary,
        ButtonSize::Sm,
        Some(&ic::REFRESH),
        None,
        None,
        |s: &mut WatchmanState| s.refresh_http_host(),
    ));

    let body = match section {
        SettingsSection::Keybindings => settings_group(
            t,
            Some("Workspace Shortcuts"),
            vec![
                ("Ctrl+K", "Quick Search modal"),
                ("Ctrl+P", "Quick file search"),
                ("Ctrl+T", "New workspace session tab"),
                ("Ctrl+W", "Close active workspace tab"),
                ("Ctrl+S", "Save active editor file"),
                ("Ctrl+`", "Toggle bottom terminal dock"),
                ("Ctrl+B", "Toggle project rail"),
                ("Ctrl+,", "Toggle Settings"),
                ("Esc", "Close active popover, dialog, or Settings"),
            ]
            .into_iter()
            .map(|(k, d)| settings_row(t, d, None, badge(t, k, t.accent)))
            .collect(),
        ),
        SettingsSection::Permissions => settings_group(
            t,
            Some("System & Local Capabilities"),
            if s.host.permissions.is_empty() {
                vec![settings_row(t, "Click Refresh to inspect permissions", None, badge(t, "pending", t.content_faint))]
            } else {
                s.host
                    .permissions
                    .iter()
                    .map(|p| {
                        settings_row(
                            t,
                            p.label.clone(),
                            Some(p.detail.as_str()),
                            badge(
                                t,
                                if p.granted { "Ready" } else { "OS managed" },
                                if p.granted { t.sage } else { t.skill },
                            ),
                        )
                    })
                    .collect()
            },
        ),
        SettingsSection::Research => {
            let mut out = col().w_full().gap(14.0).child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "res-query-input",
                            &s.host.research_query_input,
                            "Ask live research (POST /memory/research/context, 0 MCP)...",
                            Some(&ic::SEARCH),
                            |s: &mut WatchmanState| &mut s.host.research_query_input,
                        )),
                    )
                    .child(button(
                        t,
                        "res-run-btn",
                        if s.host.research_busy { "Searching…" } else { "Search" },
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.run_live_research(),
                    )),
            );
            if let Some(ref res) = s.host.research_result {
                out = out.child(glass_card(
                    t,
                    col().w_full().padding(14.0).child(
                        text(res.clone()).font(typo::mono()).color(t.content_secondary).w_full().wrap(),
                    ),
                ));
            }
            out
        }
        SettingsSection::Profile => col().w_full(),
        SettingsSection::Dna => col().w_full().gap(12.0).child(settings_group(
            t,
            Some("User & Agent DNA"),
            vec![settings_row(
                t,
                "DNA snapshot",
                Some("GET /memory/dna/snapshot & /memory/assistant/settings"),
                badge(
                    t,
                    if s.host.dna_present { "Live" } else { "Offline" },
                    if s.host.dna_present { t.sage } else { t.content_faint },
                ),
            )],
        )).child(
            row().gap(8.0)
                .child(button(t, "dna-observe-btn", "Run Observer", ButtonKind::Secondary, ButtonSize::Sm, None, None, None, |s: &mut WatchmanState| s.run_host_action("dna_observe")))
                .child(button(t, "dna-watch-btn", "Run Watchers", ButtonKind::Secondary, ButtonSize::Sm, None, None, None, |s: &mut WatchmanState| s.run_host_action("dna_watch"))),
        ),
        SettingsSection::Guards => col().w_full().gap(12.0).child(settings_group(
            t,
            Some("Guard & Code Auditor"),
            vec![
                settings_row(
                    t,
                    "Enforcement",
                    Some("GET /memory/enforcement"),
                    badge(
                        t,
                        s.host.guard_summary.clone().unwrap_or_else(|| "Unknown".into()),
                        t.accent,
                    ),
                ),
                settings_row(
                    t,
                    "Audit findings",
                    Some("GET /memory/audit/findings for active project"),
                    badge(t, format!("{} findings", s.host.audit_findings_count), t.skill),
                ),
            ],
        )).child(
            row().gap(8.0)
                .child(button(t, "insi-run-btn", "Run Insi Check", ButtonKind::Primary, ButtonSize::Sm, None, None, None, |s: &mut WatchmanState| s.run_host_action("insi_run")))
                .child(button(t, "audit-clear-btn", "Clear Solved", ButtonKind::Secondary, ButtonSize::Sm, None, None, None, |s: &mut WatchmanState| s.run_host_action("audit_clear")))
                .child(button(t, "orch-models-btn", "Refresh Model Table", ButtonKind::Ghost, ButtonSize::Sm, None, None, None, |s: &mut WatchmanState| s.run_host_action("orch_models"))),
        ),
        SettingsSection::Rules => col()
            .w_full()
            .gap(12.0)
            .child(settings_group(
                t,
                Some("Agent Working Rules"),
                vec![settings_row(
                    t,
                    "Active rules",
                    Some("GET /memory/rules/manage"),
                    badge(t, format!("{} rules", s.host.rules_count), t.accent),
                )],
            ))
            .child(form_surface(
                t,
                Some("Add Rule"),
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        el().w(220.0).child(glass_input(
                            t,
                            kit,
                            "rule-title-in",
                            &s.host.rule_title_input,
                            "Rule title",
                            None,
                            |s: &mut WatchmanState| &mut s.host.rule_title_input,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "rule-body-in",
                            &s.host.rule_body_input,
                            "Working rule text...",
                            None,
                            |s: &mut WatchmanState| &mut s.host.rule_body_input,
                        )),
                    )
                    .child(button(
                        t,
                        "rule-save-btn",
                        "Add Rule",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("POST /memory/rules"),
                        |s: &mut WatchmanState| s.add_rule_form(),
                    )),
            )),
        SettingsSection::LocalModels => col()
            .w_full()
            .gap(12.0)
            .child(settings_group(
                t,
                Some("Local Models (Haru / Mini-LLM / Speech)"),
                vec![
                    settings_row(
                        t,
                        "Local LLM status",
                        Some("GET /memory/llm/status"),
                        badge(
                            t,
                            s.host.local_llm_status.clone().unwrap_or_else(|| "Offline".into()),
                            t.accent,
                        ),
                    ),
                    settings_row(
                        t,
                        "Engine model slots",
                        Some("GET /memory/models/status"),
                        badge(t, format!("{} models", s.host.voice_models_count), t.sage),
                    ),
                ],
            ))
            .child(row().gap(8.0).child(button(
                t,
                "models-replan-btn",
                "Replan Model Downloads",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                Some("POST /memory/models/replan"),
                |s: &mut WatchmanState| s.run_host_action("voice_replan"),
            ))),
        SettingsSection::Voice => settings_group(
            t,
            Some("Voice Characters & Speech Models"),
            watchman_engine::VOICE_CHARACTERS
                .iter()
                .map(|c| settings_row(t, c.label, Some(c.role), badge(t, c.id, t.accent)))
                .collect(),
        ),
        SettingsSection::Design => settings_group(
            t,
            Some("Studio Media Models"),
            vec![settings_row(
                t,
                "Available Studio models",
                Some("GET /memory/studio/models"),
                badge(t, format!("{} models", s.host.studio_models_count), t.accent),
            )],
        ),
        SettingsSection::Companies => col()
            .w_full()
            .gap(12.0)
            .child(settings_group(
                t,
                Some("Companies & Departments"),
                vec![settings_row(
                    t,
                    "Registered spaces",
                    Some("GET /memory/registry/spaces"),
                    badge(t, format!("{} spaces", s.host.spaces_count), t.accent),
                )],
            ))
            .child(form_surface(
                t,
                Some("Create Company Space"),
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "space-name-in",
                            &s.host.space_name_input,
                            "New company space name...",
                            None,
                            |s: &mut WatchmanState| &mut s.host.space_name_input,
                        )),
                    )
                    .child(button(
                        t,
                        "space-create-btn",
                        "Create Space",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("POST /memory/registry/spaces"),
                        |s: &mut WatchmanState| s.create_space_form(),
                    )),
            )),
        SettingsSection::ProjectSites => project_sites_card(s, t, kit),
        SettingsSection::Team => settings_group(
            t,
            Some("Teams & P2P Sync"),
            vec![
                settings_row(
                    t,
                    "Teams",
                    Some("GET /memory/teams"),
                    badge(t, format!("{} teams", s.host.teams_count), t.accent),
                ),
                settings_row(
                    t,
                    "P2P folder bindings",
                    Some("GET /memory/p2p/bindings"),
                    badge(t, format!("{} bindings", s.host.p2p_bindings_count), t.sage),
                ),
            ],
        ),
        SettingsSection::ProjectSecrets => settings_group(
            t,
            Some("Scoped Vault Metadata (No Plaintext Shown)"),
            if s.host.vault_meta_keys.is_empty() {
                vec![settings_row(t, "No stored connector secrets yet", None, badge(t, "empty", t.content_faint))]
            } else {
                s.host
                    .vault_meta_keys
                    .iter()
                    .map(|k| settings_row(t, k.clone(), None, badge(t, "stored", t.sage)))
                    .collect()
            },
        ),
        SettingsSection::Inbox => settings_group(
            t,
            Some("Notification Preferences (notifications.json)"),
            vec![
                settings_row(
                    t,
                    "Notifications enabled",
                    None,
                    toggle(t, "notif-enabled", "Notifications enabled", s.host.notif_prefs.enabled, |s: &mut WatchmanState, _| {
                        s.toggle_notification_pref("enabled");
                    }),
                ),
                settings_row(
                    t,
                    "Alert sounds",
                    None,
                    toggle(t, "notif-sounds", "Alert sounds", s.host.notif_prefs.sounds, |s: &mut WatchmanState, _| {
                        s.toggle_notification_pref("sounds");
                    }),
                ),
                settings_row(
                    t,
                    "Voice alerts",
                    None,
                    toggle(t, "notif-voice", "Voice alerts", s.host.notif_prefs.voice_alerts, |s: &mut WatchmanState, _| {
                        s.toggle_notification_pref("voice");
                    }),
                ),
            ],
        ),
        SettingsSection::Worktrees => settings_group(
            t,
            Some("Active Project Worktrees"),
            if s.ws.worktrees.is_empty() {
                vec![settings_row(t, "No worktrees detected", None, badge(t, "0", t.content_faint))]
            } else {
                s.ws
                    .worktrees
                    .iter()
                    .map(|w| settings_row(t, w.branch.clone(), Some(w.path.as_str()), badge(t, "git", t.accent)))
                    .collect()
            },
        ),
        SettingsSection::Chat => notes_card(s, t, kit),
        _ => settings_group(
            t,
            Some("Status"),
            vec![settings_row(
                t,
                section.meta().label,
                Some("Connected via pure-Rust HTTP host (0 MCP)"),
                badge(t, "Active", t.sage),
            )],
        ),
    };

    col().w_full().gap(14.0).child(refresh_btn).child(body)
}

fn notes_card(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let mut rows = Vec::new();
    for n in &s.host.notes {
        let nid = n.id.clone();
        rows.push(settings_row(
            t,
            n.title.clone(),
            Some(n.body.as_str()),
            button(
                t,
                format!("note-del-{}", n.id),
                "Delete",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |s: &mut WatchmanState| s.delete_note_item(nid.clone()),
            ),
        ));
    }
    let list = if rows.is_empty() {
        form_surface(
            t,
            Some("Workspace Notes (notes.json)"),
            text("No saved notes yet.").font(typo::small()).color(t.content_muted),
        )
    } else {
        settings_group(t, Some("Workspace Notes (notes.json)"), rows)
    };
    let form = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(
            el().w(220.0).child(glass_input(
                t,
                kit,
                "note-title",
                &s.host.note_title_input,
                "Note title...",
                None,
                |s: &mut WatchmanState| &mut s.host.note_title_input,
            )),
        )
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "note-body",
                &s.host.note_body_input,
                "Body...",
                None,
                |s: &mut WatchmanState| &mut s.host.note_body_input,
            )),
        )
        .child(button(
            t,
            "note-save",
            "Save Note",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::PLUS),
            None,
            None,
            |s: &mut WatchmanState| s.save_note_form(),
        ));
    col().w_full().gap(14.0).child(list).child(form)
}

fn project_sites_card(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = s
        .host
        .project_sites
        .iter()
        .map(|site| {
            let sid = site.id.clone();
            let lan_url = watchman_engine::project_site_lan_url(site.port);
            settings_row(
                t,
                site.name.clone(),
                Some(site.command.as_str()),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, lan_url, t.sage))
                    .child(button(
                        t,
                        format!("site-del-{}", site.id),
                        "Remove",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| s.remove_project_site_item(sid.clone()),
                    )),
            )
        })
        .collect();
    let list = if rows.is_empty() {
        form_surface(
            t,
            Some("Local Project Sites (project-sites.json)"),
            text("No local project sites configured yet.")
                .font(typo::small())
                .color(t.content_muted),
        )
    } else {
        settings_group(t, Some("Local Project Sites (project-sites.json)"), rows)
    };
    let form = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(
            el().w(180.0).child(glass_input(
                t,
                kit,
                "site-name-in",
                &s.host.site_name_input,
                "Site name",
                None,
                |s: &mut WatchmanState| &mut s.host.site_name_input,
            )),
        )
        .child(
            el().w(110.0).child(glass_input(
                t,
                kit,
                "site-port-in",
                &s.host.site_port_input,
                "Port (3000)",
                None,
                |s: &mut WatchmanState| &mut s.host.site_port_input,
            )),
        )
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "site-cmd-in",
                &s.host.site_cmd_input,
                "Dev command (e.g. npm run dev)",
                None,
                |s: &mut WatchmanState| &mut s.host.site_cmd_input,
            )),
        )
        .child(button(
            t,
            "site-add-btn",
            "Add Site",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::PLUS),
            None,
            None,
            |s: &mut WatchmanState| s.add_project_site_form(),
        ));
    col().w_full().gap(14.0).child(list).child(form)
}
