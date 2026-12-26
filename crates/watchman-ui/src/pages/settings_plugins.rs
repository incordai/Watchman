//! Settings › Plugins (`SettingsWorkspaceSections.tsx` `PluginLibrary` · `PluginSignIn` · `McpSources`).
//! 3 compact left-aligned icon tabs:
//! - `Plugins` — Installed Claude/Watchman plugins + SHA-256 integrity verification
//! - `Auth` — Plugin credential status (`GET /memory/plugins/auth`), save key (`POST /memory/plugins/auth/key`), sign out
//! - `Sources` — Engine HTTP source inventory (`fetch_mcp_sources` read-only inventory, 0 MCP client)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, form_surface, glass_input,
    settings_group, settings_row, settings_tabs,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{PluginsSettingsTab, WatchmanState};

const PLUGINS_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "plugins",
        label: "Plugins",
        icon: &ic::PLUG,
        description: Some("Installed local plugins with SHA-256 integrity verification."),
    },
    SettingsTabDef {
        id: "auth",
        label: "Auth",
        icon: &ic::KEY,
        description: Some("API keys and sign-in status for plugin services via inmem."),
    },
    SettingsTabDef {
        id: "sources",
        label: "Sources",
        icon: &ic::GLOBE,
        description: Some("External tool and data sources reported by the local engine."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.agent_sec.plugins_tab;
    let active_id = match tab {
        PluginsSettingsTab::Plugins => "plugins",
        PluginsSettingsTab::Auth => "auth",
        PluginsSettingsTab::Sources => "sources",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "plugins-set",
            &PLUGINS_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agent_sec.plugins_tab = match id {
                    "auth" => PluginsSettingsTab::Auth,
                    "sources" => PluginsSettingsTab::Sources,
                    _ => PluginsSettingsTab::Plugins,
                };
            },
        ))
        .child(button(
            t,
            "plugins-reload-btn",
            "Reload",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Re-scan installed plugins, plugin auth, and engine sources"),
            |st: &mut WatchmanState| st.refresh_plugins_settings(),
        ));

    let body = match tab {
        PluginsSettingsTab::Plugins => library_tab(s, t, kit),
        PluginsSettingsTab::Auth => auth_tab(s, t, kit),
        PluginsSettingsTab::Sources => sources_tab(s, t),
    };

    col()
        .key("settings-plugins-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn library_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let mut rows: Vec<El> = if s.deep.claude_plugins.is_empty() {
        vec![settings_row(
            t,
            "No installed plugins found",
            Some("Scans ~/.claude/plugins/installed_plugins.json with SHA-256 verification."),
            badge(t, "0 installed", t.content_faint),
        )]
    } else {
        s.deep
            .claude_plugins
            .iter()
            .enumerate()
            .map(|(idx, p)| {
                let path_verify = p.install_path.clone();
                let id_tog = p.id.clone();
                let sc_tog = p.scope.clone();
                let pp_tog = p.project_path.clone();
                let next_enable = !p.enabled;
                let id_rep = p.id.clone();
                let sc_rep = p.scope.clone();
                let pp_rep = p.project_path.clone();
                let id_upd = p.id.clone();
                let sc_upd = p.scope.clone();
                let pp_upd = p.project_path.clone();
                let id_rm = p.id.clone();
                let sc_rm = p.scope.clone();
                let pp_rm = p.project_path.clone();
                let key_suffix = format!("{idx}-{}-{}", p.scope, p.id);
                let integrity_ok = p.missing_files.is_empty();
                let sub = if integrity_ok {
                    format!("v{} · {} · {}", p.version, p.scope, p.install_path)
                } else {
                    format!(
                        "v{} · {} · missing: {}",
                        p.version,
                        p.scope,
                        p.missing_files.join(", ")
                    )
                };
                settings_row(
                    t,
                    p.id.clone(),
                    Some(sub.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, p.scope.clone(), t.content_muted))
                        .child(badge(
                            t,
                            if integrity_ok {
                                "Integrity OK".to_string()
                            } else {
                                format!("{} missing", p.missing_files.len())
                            },
                            if integrity_ok { t.sage } else { t.danger },
                        ))
                        .child(badge(
                            t,
                            if p.sha256_manifest.is_some() {
                                "SHA-256"
                            } else {
                                "Local"
                            },
                            t.accent,
                        ))
                        .children((!integrity_ok).then(|| {
                            button(
                                t,
                                format!("plugin-repair-{key_suffix}"),
                                "Repair",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::REFRESH_CW),
                                None,
                                Some("Back up registry and reinstall this damaged plugin"),
                                move |st: &mut WatchmanState| {
                                    st.repair_claude_plugin_action(
                                        id_rep.clone(),
                                        sc_rep.clone(),
                                        pp_rep.clone(),
                                    );
                                },
                            )
                        }))
                        .child(button(
                            t,
                            format!("plugin-verify-{key_suffix}"),
                            "Verify SHA-256",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::SHIELD),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.verify_plugin_sha256_action(path_verify.clone());
                            },
                        ))
                        .child(button(
                            t,
                            format!("plugin-toggle-{key_suffix}"),
                            if p.enabled { "Disable" } else { "Enable" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            Some(if p.enabled {
                                "Run `claude plugin disable`"
                            } else {
                                "Run `claude plugin enable`"
                            }),
                            move |st: &mut WatchmanState| {
                                st.toggle_claude_plugin_enabled_action(
                                    id_tog.clone(),
                                    sc_tog.clone(),
                                    pp_tog.clone(),
                                    next_enable,
                                );
                            },
                        ))
                        .child(button(
                            t,
                            format!("plugin-update-{key_suffix}"),
                            "Update",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::REFRESH_CW),
                            None,
                            Some("Run `claude plugin update`"),
                            move |st: &mut WatchmanState| {
                                st.update_claude_plugin_action(
                                    id_upd.clone(),
                                    sc_upd.clone(),
                                    pp_upd.clone(),
                                );
                            },
                        ))
                        .child(button(
                            t,
                            format!("plugin-uninstall-{key_suffix}"),
                            "Remove",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            Some("Run `claude plugin uninstall`"),
                            move |st: &mut WatchmanState| {
                                st.uninstall_claude_plugin_action(
                                    id_rm.clone(),
                                    sc_rm.clone(),
                                    pp_rm.clone(),
                                );
                            },
                        )),
                )
            })
            .collect()
    };

    if let Some(ref res) = s.deep.plugin_verify_result {
        rows.push(
            el().px(16.0).py(10.0).child(
                text(res.clone()).font(typo::mono()).color(t.sage),
            ),
        );
    }

    let install_form = form_surface(
        t,
        Some("Install Claude Code plugin (`claude plugin install <plugin>`)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "plugin-install-in",
                    &s.agent_sec.plugin_install_in,
                    "Plugin identifier (e.g. plugin-name@claude-plugins-official)…",
                    Some(&ic::PLUG),
                    |st: &mut WatchmanState| &mut st.agent_sec.plugin_install_in,
                )),
            )
            .child(button(
                t,
                "plugin-install-btn",
                if s.agent_sec.plugin_cli_busy { "Working…" } else { "Install" },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("Install a Claude Code plugin via the local Claude CLI"),
                |st: &mut WatchmanState| st.install_claude_plugin_action(),
            )),
    );

    let official_section = (!s.deep.official_claude_plugins.is_empty()).then(|| {
        let cat_rows: Vec<El> = s
            .deep
            .official_claude_plugins
            .iter()
            .map(|p| {
                let spec = format!(
                    "{}@{}",
                    p.name,
                    watchman_engine::OFFICIAL_CLAUDE_MARKETPLACE
                );
                let mut meta = Vec::new();
                if let Some(ref cat) = p.category {
                    meta.push(cat.clone());
                }
                if let Some(ref ver) = p.version {
                    meta.push(format!("v{ver}"));
                }
                if !p.description.is_empty() {
                    meta.push(p.description.clone());
                }
                let sub = meta.join(" · ");
                settings_row(
                    t,
                    p.name.clone(),
                    (!sub.is_empty()).then_some(sub.as_str()),
                    if p.installed {
                        badge(t, "Installed", t.sage)
                    } else {
                        button(
                            t,
                            format!("plugin-official-install-{}", p.name),
                            "Install",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::PLUS),
                            None,
                            Some("Install from Anthropic's official Claude marketplace"),
                            move |st: &mut WatchmanState| {
                                st.install_claude_plugin_spec_action(spec.clone());
                            },
                        )
                    },
                )
            })
            .collect();
        settings_group(
            t,
            Some("Official Claude Marketplace (claude-plugins-official)"),
            cat_rows,
        )
    });

    col()
        .key("plugins-set-panel-plugins")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Installed plugins"), rows))
        .child(install_form)
        .children(official_section)
}

fn auth_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = if s.agent_sec.plugin_auths.is_empty() {
        vec![settings_row(
            t,
            "No plugin auth records yet",
            Some("Polled from inmem GET /memory/plugins/auth"),
            badge(t, "None", t.content_faint),
        )]
    } else {
        s.agent_sec
            .plugin_auths
            .iter()
            .map(|a| {
                let srv = a.server.clone();
                let srv_oauth = a.server.clone();
                settings_row(
                    t,
                    a.server.clone(),
                    Some(a.kind.as_str()),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(badge(
                            t,
                            if a.configured { "Signed in" } else { "Not set" },
                            if a.configured { t.sage } else { t.content_faint },
                        ))
                        .children((!a.configured).then(|| {
                            button(
                                t,
                                format!("pauth-in-{}", a.server),
                                "Sign in",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("Start browser OAuth sign-in via inmem"),
                                move |st: &mut WatchmanState| {
                                    st.start_plugin_oauth_action(srv_oauth.clone());
                                },
                            )
                        }))
                        .children(a.configured.then(|| {
                            button(
                                t,
                                format!("pauth-out-{}", a.server),
                                "Sign out",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.sign_out_plugin_auth_action(srv.clone());
                                },
                            )
                        })),
                )
            })
            .collect()
    };

    let form = form_surface(
        t,
        Some("Save plugin API key (POST /memory/plugins/auth/key)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                el().w(160.0).shrink_by(0.0).child(glass_input(
                    t,
                    kit,
                    "pauth-srv-in",
                    &s.agent_sec.plugin_auth_server_in,
                    "Plugin / server name",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.plugin_auth_server_in,
                )),
            )
            .child(
                el().w(120.0).shrink_by(0.0).child(glass_input(
                    t,
                    kit,
                    "pauth-name-in",
                    &s.agent_sec.plugin_auth_name_in,
                    "Key name",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.plugin_auth_name_in,
                )),
            )
            .child(
                el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "pauth-val-in",
                    &s.agent_sec.plugin_auth_val_in,
                    "Secret value…",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.plugin_auth_val_in,
                )),
            )
            .child(button(
                t,
                "pauth-save-btn",
                "Save Key",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::KEY),
                None,
                None,
                |st: &mut WatchmanState| st.save_plugin_auth_action(),
            )),
    );

    col()
        .key("plugins-set-panel-auth")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Plugin credentials"), rows))
        .child(form)
}

fn sources_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let rows: Vec<El> = if s.agent_sec.plugin_sources.is_empty() {
        vec![settings_row(
            t,
            "No external sources reported",
            Some("Watchman-RUST connects directly to local Incord engines over pure HTTP (0 MCP)."),
            badge(t, "0 MCP", t.sage),
        )]
    } else {
        s.agent_sec
            .plugin_sources
            .iter()
            .map(|src| settings_row(t, src.clone(), Some("Reported by engine"), badge(t, "Source", t.accent)))
            .collect()
    };

    col()
        .key("plugins-set-panel-sources")
        .w_full()
        .child(settings_group(t, Some("Engine sources"), rows))
}
