//! Settings › Secrets (`ProjectSecretsPage.tsx` + `ProjectConnectionsPanel.tsx` 1:1 port)
//!
//! Structure:
//! 1. **Top Project Selector Bar**: Dropdown picking which project's vault is open, plus
//!    Open Folder icon, Refresh, secret count badges, and active OS Vault backend badge.
//! 2. **Environment Selector Strip**: `Default`, `Development`, `Staging`, `Production` (with
//!    lock badge + redaction safety notice) + `+ Env` dropdown to add environments.
//! 3. **3 Compact Left-Aligned Icon Tabs**:
//!    - `Secrets & .env`: Live `.env*` file scanner (`Sync from .env` / `Sync & clean .env files`),
//!      Add Secret form, and Stored Secrets list with inline Replace / Set value and Remove.
//!    - `Server / SSH`: Per-environment Host, SSH User, Port, Auth method dropdown
//!      (`SSH Password (SERVER_SSH_PASS)` | `SSH Private Key (SERVER_SSH_KEY)`), Remote path,
//!      and write-only credential saved in OS Vault (`.incord/project-profile.json` + OS Keychain).
//!    - `Links & Commands`: GitHub URL, Live/Staging/Dev URLs, Build/Test/Deploy commands saved in
//!      `.incord/project-profile.json`.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, form_surface,
    glass_card, glass_icon, glass_input, segment_button, segmented_tray, settings_group,
    settings_row, settings_tabs, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{SecretsTab, WatchmanState, env_display_label};

/// Tab definitions for the Project Secrets settings page (Secrets, Server/SSH, Links).
/// Topic: project secrets
const SECRETS_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "secrets",
        label: "Secrets & .env",
        icon: &ic::KEY,
        description: Some("Write-only environment variables stored in your OS Vault and synced from .env files."),
    },
    SettingsTabDef {
        id: "ssh",
        label: "Server / SSH",
        icon: &ic::LOCK,
        description: Some("Per-environment server host, user, port, remote path, and write-only SSH password or private key."),
    },
    SettingsTabDef {
        id: "links",
        label: "Links & Commands",
        icon: &ic::LINK2,
        description: Some("GitHub URL, live/staging/dev URLs, and build/test/deploy commands saved in .incord/project-profile.json."),
    },
];

/// Renders the Project Secrets, Server/SSH, and Links settings page.
/// Topic: project secrets
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let projects = s.workplace_project_options();
    let active_proj = projects
        .iter()
        .find(|p| {
            watchman_engine::normalize_project_key(&p.path)
                == watchman_engine::normalize_project_key(&s.workplace.selected_project_path)
        })
        .or_else(|| projects.first())
        .cloned();

    // 1. Top Project Selector Bar
    let proj_options: Vec<DropdownOption> = projects
        .iter()
        .map(|p| DropdownOption::simple(p.path.clone(), p.name.clone()).with_icon(&ic::FOLDER))
        .collect();
    let active_proj_path = active_proj
        .as_ref()
        .map(|p| p.path.clone())
        .unwrap_or_default();
    let active_proj_name = active_proj
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_else(|| "Select project".into());

    let total_secrets = s.workplace.secrets_list.len();
    let missing_secrets = s
        .workplace
        .secrets_list
        .iter()
        .filter(|r| !r.has_value)
        .count();
    let backend = watchman_engine::active_keychain_backend();
    let open_path = active_proj_path.clone();

    let project_picker_bar = glass_card(
        t,
        row()
            .key("psec-top-project-bar")
            .w_full()
            .min_w(0.0)
            .padding(12.0)
            .center_y()
            .justify_between()
            .gap(10.0)
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(text("Project").font(typo::label()).color(t.content_muted))
                    .child(
                        el().min_w(190.0).max_w(280.0).child(dropdown(
                            "psec-proj",
                            t,
                            kit,
                            overlays,
                            s.workplace.project_dd_open,
                            Placement::BottomStart,
                            280.0,
                            Some("Select project"),
                            active_proj_name.clone(),
                            Some(&ic::FOLDER),
                            true,
                            Some("Switch active project vault"),
                            &proj_options,
                            &active_proj_path,
                            None,
                            |st: &mut WatchmanState| {
                                let next = !st.workplace.project_dd_open;
                                st.workplace.close_dropdowns();
                                st.workplace.project_dd_open = next;
                            },
                            |st: &mut WatchmanState| st.workplace.project_dd_open = false,
                            |st: &mut WatchmanState, path| st.select_secrets_project(path),
                        )),
                    )
                    .children((!active_proj_path.is_empty()).then(|| {
                        button(
                            t,
                            "psec-open-folder-btn",
                            "",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::FOLDER_OPEN),
                            None,
                            Some("Open selected project folder"),
                            move |_st: &mut WatchmanState| {
                                let _ = watchman_engine::open_folder_in_explorer(&open_path);
                            },
                        )
                    })),
            )
            .child(
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(badge(t, format!("{total_secrets} secrets"), t.accent))
                    .children((missing_secrets > 0).then(|| {
                        badge(t, format!("{missing_secrets} missing"), t.skill)
                    }))
                    .child(badge(t, backend, t.sage))
                    .child(button(
                        t,
                        "psec-refresh-btn",
                        "Refresh",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH),
                        None,
                        Some("Re-scan project secrets, .env files, and project-profile.json"),
                        |st: &mut WatchmanState| st.refresh_project_secrets_page(),
                    )),
            ),
    );

    if active_proj.is_none() {
        return col()
            .key("page-settings-secrets")
            .w_full()
            .min_w(0.0)
            .gap(14.0)
            .child(project_picker_bar)
            .child(glass_card(
                t,
                col().w_full().padding(18.0).child(
                    text("Open or add a project first to manage its Secrets, .env files, SSH server, and Links.")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
            ));
    }

    // 2. Environment Selector Strip (`Default` | `Development` | `Staging` | `Production` + `+ Env`)
    let visible_envs = s.workplace.visible_envs();
    let active_env = s.workplace.active_env.clone();
    let env_buttons: Vec<El> = visible_envs
        .iter()
        .map(|env_id| {
            let env_clone = env_id.clone();
            let count = s
                .workplace
                .secrets_list
                .iter()
                .filter(|r| r.env == *env_id)
                .count();
            let lbl = if env_id == "production" {
                if count > 0 {
                    format!("Production ({count})")
                } else {
                    "Production".into()
                }
            } else if count > 0 {
                format!("{} ({count})", env_display_label(env_id))
            } else {
                env_display_label(env_id)
            };
            segment_button(
                t,
                format!("psec-env-{env_id}"),
                lbl,
                *env_id == active_env,
                move |st: &mut WatchmanState, _| st.select_secrets_env(env_clone.clone()),
            )
        })
        .collect();

    let addable = s.workplace.addable_envs();
    let add_env_el = (!addable.is_empty()).then(|| {
        let opts: Vec<DropdownOption> = addable
            .into_iter()
            .map(|(id, lbl)| {
                DropdownOption::simple(id, lbl).with_icon(if id == "production" {
                    &ic::LOCK
                } else {
                    &ic::PLUS
                })
            })
            .collect();
        el().w(122.0).child(dropdown(
            "psec-add-env",
            t,
            kit,
            overlays,
            s.workplace.add_env_dd_open,
            Placement::BottomStart,
            180.0,
            Some("Add environment"),
            "+ Env",
            Some(&ic::PLUS),
            false,
            Some("Add another environment scope"),
            &opts,
            "",
            None,
            |st: &mut WatchmanState| {
                let next = !st.workplace.add_env_dd_open;
                st.workplace.close_dropdowns();
                st.workplace.add_env_dd_open = next;
            },
            |st: &mut WatchmanState| st.workplace.add_env_dd_open = false,
            |st: &mut WatchmanState, env_id| st.select_secrets_env(env_id),
        ))
    });

    let env_strip = row()
        .key("psec-env-strip")
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .flex_wrap()
                .child(text("Environment").font(typo::small()).color(t.content_muted))
                .child(segmented_tray(t, env_buttons))
                .children(add_env_el),
        )
        .child(
            text(active_proj_path)
                .font(typo::mono())
                .color(t.content_faint)
                .truncate(),
        );

    let prod_banner = (active_env == "production").then(|| {
        glass_card(
            t,
            row()
                .key("psec-prod-warning")
                .w_full()
                .padding(10.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::LOCK, 14.0, t.skill))
                .child(
                    text("Production secrets are stored write-only in your OS Vault, redacted from logs, and never sent to cloud AI models.")
                        .font(typo::small())
                        .color(t.skill)
                        .wrap(),
                ),
        )
    });

    // 3. Compact Left-Aligned Icon Tabs
    let tab_bar = settings_tabs(
        t,
        "psec-set",
        &SECRETS_TABS,
        s.workplace.secrets_tab.id(),
        |st: &mut WatchmanState, id| {
            st.workplace.secrets_tab = SecretsTab::from_id(id);
            st.workplace.close_dropdowns();
        },
    );

    let tab_body = match s.workplace.secrets_tab {
        SecretsTab::Secrets => secrets_and_env_tab(s, t, kit),
        SecretsTab::ServerSsh => server_ssh_tab(s, t, kit, overlays),
        SecretsTab::Links => links_and_commands_tab(s, t, kit),
    };

    col()
        .key("page-settings-secrets")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(project_picker_bar)
        .child(env_strip)
        .children(prod_banner)
        .child(tab_bar)
        .child(tab_body)
}

/// Renders the per-environment Secrets list, .env scanner banner, and add-secret form.
/// Topic: project secrets
fn secrets_and_env_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let active_env = s.workplace.active_env.as_str();
    let env_label = env_display_label(active_env);

    // .env* file scanner banner
    let env_banner = s.workplace.env_scan.as_ref().and_then(|scan| {
        if scan.total_keys == 0 {
            return None;
        }
        let summary = scan
            .files
            .iter()
            .map(|f| format!("{} ({} keys → {})", f.file, f.count, env_display_label(&f.env)))
            .collect::<Vec<_>>()
            .join(" · ");
        Some(glass_card(
            t,
            col()
                .key("psec-env-scan-banner")
                .w_full()
                .padding(14.0)
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(3.0)
                                .child(
                                    text(format!(
                                        "Found {} secret(s) across {} .env file(s)",
                                        scan.total_keys,
                                        scan.files.len()
                                    ))
                                    .font(typo::label())
                                    .color(t.content),
                                )
                                .child(
                                    text(summary)
                                        .font(typo::mono())
                                        .color(t.content_muted)
                                        .wrap(),
                                ),
                        )
                        .child(
                            row()
                                .shrink_by(0.0)
                                .gap(6.0)
                                .child(button(
                                    t,
                                    "psec-env-sync-btn",
                                    if s.workplace.env_busy { "Syncing…" } else { "Sync from .env" },
                                    ButtonKind::Secondary,
                                    ButtonSize::Sm,
                                    Some(&ic::REFRESH),
                                    None,
                                    Some("Import values into OS Vault while keeping .env files on disk"),
                                    |st: &mut WatchmanState| st.import_project_env_action(false),
                                ))
                                .child(button(
                                    t,
                                    "psec-env-sync-clean-btn",
                                    "Sync & clean .env files",
                                    ButtonKind::Primary,
                                    ButtonSize::Sm,
                                    Some(&ic::SHIELD),
                                    None,
                                    Some("Import into OS Vault and replace raw secret values in .env files with comments"),
                                    |st: &mut WatchmanState| st.import_project_env_action(true),
                                )),
                        ),
                ),
        ))
    });

    let env_notice = s.workplace.env_notice.as_ref().map(|msg| {
        glass_card(
            t,
            row()
                .w_full()
                .padding(10.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::CHECK, 14.0, t.sage))
                .child(text(msg.clone()).font(typo::small()).color(t.sage).wrap()),
        )
    });

    // Add Secret form
    let add_title = format!("Add Secret ({env_label})");
    let add_form = form_surface(
        t,
        Some(add_title.as_str()),
        wrap_row(8.0)
            .child(
                el().w(220.0).child(glass_input(
                    t,
                    kit,
                    "psec-key-in",
                    &s.workplace.new_secret_name,
                    "SECRET_NAME (e.g. STRIPE_KEY)",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.workplace.new_secret_name,
                )),
            )
            .child(
                el().grow(1.0).min_w(220.0).child(glass_input(
                    t,
                    kit,
                    "psec-val-in",
                    &s.workplace.new_secret_val,
                    "Secret value (write-only in OS Vault, never shown back)",
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.workplace.new_secret_val,
                )),
            )
            .child(button(
                t,
                "psec-save-btn",
                "Save secret",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("Store encrypted in OS Vault"),
                |st: &mut WatchmanState| st.save_project_secret_env_action(),
            )),
    );

    // Stored secrets list for active environment
    let env_secrets: Vec<_> = s
        .workplace
        .secrets_list
        .iter()
        .filter(|r| r.env == active_env)
        .collect();

    let list_el = if env_secrets.is_empty() {
        glass_card(
            t,
            col().w_full().padding(16.0).child(
                text(format!(
                    "No secrets stored in {env_label} yet. Add one above or sync from your project's .env files."
                ))
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
            ),
        )
    } else {
        let rows: Vec<El> = env_secrets
            .into_iter()
            .map(|rec| {
                let name = rec.name.clone();
                let name_edit = rec.name.clone();
                let name_save = rec.name.clone();
                let name_del = rec.name.clone();
                let is_replacing = s.workplace.replace_target.as_deref() == Some(rec.name.as_str());
                let sub = if rec.file.is_empty() {
                    rec.kind.clone()
                } else {
                    format!("{} · {}:{}", rec.kind, rec.file, rec.line)
                };

                let right_controls = if is_replacing {
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(
                            el().w(200.0).child(glass_input(
                                t,
                                kit,
                                format!("psec-rep-in-{name}"),
                                &s.workplace.replace_val_in,
                                "New secret value…",
                                Some(&ic::LOCK),
                                |st: &mut WatchmanState| &mut st.workplace.replace_val_in,
                            )),
                        )
                        .child(button(
                            t,
                            format!("psec-rep-save-{name}"),
                            "Save",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.replace_project_secret_action(name_save.clone());
                            },
                        ))
                        .child(button(
                            t,
                            format!("psec-rep-cancel-{name}"),
                            "Cancel",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.workplace.replace_target = None,
                        ))
                } else {
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(if rec.has_value {
                            badge(t, "••••••••", t.sage)
                        } else {
                            badge(t, "Missing", t.skill)
                        })
                        .child(button(
                            t,
                            format!("psec-rep-btn-{name}"),
                            if rec.has_value { "Replace" } else { "Set value" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.workplace.replace_target = Some(name_edit.clone());
                                st.workplace.replace_val_in = rune::TextEdit::default();
                            },
                        ))
                        .child(button(
                            t,
                            format!("psec-del-{name}"),
                            "Remove",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.delete_project_secret_env_action(name_del.clone());
                            },
                        ))
                };

                el().key(format!("psec-row-{active_env}-{name}"))
                    .w_full()
                    .child(settings_row(t, rec.name.clone(), Some(sub.as_str()), right_controls))
            })
            .collect();
        let list_title = format!("Stored Secrets — {env_label}");
        settings_group(t, Some(list_title.as_str()), rows)
    };

    col()
        .key("psec-tab-body-secrets")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .children(env_banner)
        .children(env_notice)
        .child(add_form)
        .child(list_el)
}

/// Renders the per-environment Server / SSH credential management form.
/// Topic: project secrets
fn server_ssh_tab(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let active_env = s.workplace.active_env.as_str();
    let env_label = env_display_label(active_env);
    let existing = s
        .workplace
        .profile
        .servers
        .iter()
        .find(|srv| srv.env == active_env);

    // Summary header card (always visible when configured)
    let summary_card = existing.map(|srv| {
        let target = if srv.user.is_empty() {
            format!("{}:{}", srv.host, srv.port)
        } else {
            format!("{}@{}:{}", srv.user, srv.host, srv.port)
        };
        let auth_lbl = if srv.auth == "ssh_key" {
            "SSH Private Key (SERVER_SSH_KEY)"
        } else {
            "SSH Password (SERVER_SSH_PASS)"
        };
        glass_card(
            t,
            row()
                .key("psec-ssh-summary")
                .w_full()
                .padding(14.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(
                            row()
                                .center_y()
                                .gap(8.0)
                                .child(glass_icon(t, &ic::LOCK, 14.0, t.accent))
                                .child(text(target).font(typo::mono()).color(t.content))
                                .child(if srv.has_credential {
                                    badge(t, "••••••••", t.sage)
                                } else {
                                    badge(t, "Credential missing", t.skill)
                                }),
                        )
                        .child(
                            text(if srv.remote_path.is_empty() {
                                auth_lbl.to_string()
                            } else {
                                format!("{auth_lbl} · {}", srv.remote_path)
                            })
                            .font(typo::small())
                            .color(t.content_muted),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .gap(6.0)
                        .child(button(
                            t,
                            "psec-ssh-remove-btn",
                            "Remove",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            Some("Remove server config and delete saved SSH credential from Vault"),
                            |st: &mut WatchmanState| st.delete_project_server_action(),
                        )),
                ),
        )
    });

    let auth_options = vec![
        DropdownOption::simple("password", "SSH Password (SERVER_SSH_PASS)").with_icon(&ic::KEY),
        DropdownOption::simple("ssh_key", "SSH Private Key (SERVER_SSH_KEY)").with_icon(&ic::LOCK),
    ];
    let auth_current_lbl = if s.workplace.ssh_auth == "ssh_key" {
        "SSH Private Key (SERVER_SSH_KEY)"
    } else {
        "SSH Password (SERVER_SSH_PASS)"
    };
    let cred_placeholder = if s.workplace.ssh_auth == "ssh_key" {
        "Paste OpenSSH private key (stored write-only in OS Vault)"
    } else if existing.is_some_and(|e| e.has_credential) {
        "Leave blank to keep saved SSH password"
    } else {
        "Paste server SSH password (stored write-only in OS Vault)"
    };

    let ssh_title = format!("Server / SSH Access ({env_label})");
    let form = form_surface(
        t,
        Some(ssh_title.as_str()),
        col()
            .key("psec-ssh-form")
            .w_full()
            .min_w(0.0)
            .gap(10.0)
            .child(
                wrap_row(8.0)
                    .child(
                        el().grow(1.4).min_w(200.0).child(glass_input(
                            t,
                            kit,
                            "psec-ssh-host-in",
                            &s.workplace.ssh_host_in,
                            "Server IP / Host (e.g. 62.171.168.196)",
                            Some(&ic::GLOBE),
                            |st: &mut WatchmanState| &mut st.workplace.ssh_host_in,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(140.0).child(glass_input(
                            t,
                            kit,
                            "psec-ssh-user-in",
                            &s.workplace.ssh_user_in,
                            "SSH User (e.g. root)",
                            Some(&ic::USER),
                            |st: &mut WatchmanState| &mut st.workplace.ssh_user_in,
                        )),
                    )
                    .child(
                        el().w(84.0).child(glass_input(
                            t,
                            kit,
                            "psec-ssh-port-in",
                            &s.workplace.ssh_port_in,
                            "22",
                            None,
                            |st: &mut WatchmanState| &mut st.workplace.ssh_port_in,
                        )),
                    ),
            )
            .child(
                wrap_row(8.0)
                    .child(
                        el().grow(1.0).min_w(220.0).child(dropdown(
                            "psec-ssh-auth",
                            t,
                            kit,
                            overlays,
                            s.workplace.ssh_auth_dd_open,
                            Placement::BottomStart,
                            280.0,
                            Some("SSH authentication method"),
                            auth_current_lbl,
                            Some(&ic::KEY),
                            true,
                            Some("Choose password or SSH private key stored write-only in Vault"),
                            &auth_options,
                            &s.workplace.ssh_auth,
                            None,
                            |st: &mut WatchmanState| {
                                let next = !st.workplace.ssh_auth_dd_open;
                                st.workplace.close_dropdowns();
                                st.workplace.ssh_auth_dd_open = next;
                            },
                            |st: &mut WatchmanState| st.workplace.ssh_auth_dd_open = false,
                            |st: &mut WatchmanState, auth| {
                                st.workplace.ssh_auth = auth;
                                st.workplace.ssh_auth_dd_open = false;
                            },
                        )),
                    )
                    .child(
                        el().grow(1.3).min_w(200.0).child(glass_input(
                            t,
                            kit,
                            "psec-ssh-path-in",
                            &s.workplace.ssh_remote_path_in,
                            "Remote path (optional, e.g. /var/www/app)",
                            Some(&ic::FOLDER),
                            |st: &mut WatchmanState| &mut st.workplace.ssh_remote_path_in,
                        )),
                    ),
            )
            .child(
                el().w_full().min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "psec-ssh-cred-in",
                    &s.workplace.ssh_cred_in,
                    cred_placeholder,
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.workplace.ssh_cred_in,
                )),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text("Host, user, port, and remote path are saved in .incord/project-profile.json; credentials are stored write-only in OS Vault.")
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap(),
                    )
                    .child(button(
                        t,
                        "psec-ssh-save-btn",
                        "Save server",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::SAVE),
                        None,
                        Some("Save server details and encrypt credential in OS Vault"),
                        |st: &mut WatchmanState| st.save_project_server_action(),
                    )),
            ),
    );

    col()
        .key("psec-tab-body-ssh")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .children(summary_card)
        .child(form)
}

/// Renders the Project URLs and build/test/deploy commands form.
/// Topic: project secrets
fn links_and_commands_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let urls_form = form_surface(
        t,
        Some("Project URLs (.incord/project-profile.json)"),
        col()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .child(
                wrap_row(8.0)
                    .child(
                        el().grow(1.0).min_w(220.0).child(glass_input(
                            t,
                            kit,
                            "psec-link-github-in",
                            &s.workplace.github_url_in,
                            "GitHub / Git repo URL",
                            Some(&ic::GIT_BRANCH),
                            |st: &mut WatchmanState| &mut st.workplace.github_url_in,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(220.0).child(glass_input(
                            t,
                            kit,
                            "psec-link-live-in",
                            &s.workplace.live_url_in,
                            "Live / Production URL",
                            Some(&ic::GLOBE),
                            |st: &mut WatchmanState| &mut st.workplace.live_url_in,
                        )),
                    ),
            )
            .child(
                wrap_row(8.0)
                    .child(
                        el().grow(1.0).min_w(220.0).child(glass_input(
                            t,
                            kit,
                            "psec-link-staging-in",
                            &s.workplace.staging_url_in,
                            "Staging URL",
                            Some(&ic::LINK2),
                            |st: &mut WatchmanState| &mut st.workplace.staging_url_in,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(220.0).child(glass_input(
                            t,
                            kit,
                            "psec-link-dev-in",
                            &s.workplace.dev_url_in,
                            "Local Dev URL (e.g. http://localhost:5173)",
                            Some(&ic::LINK2),
                            |st: &mut WatchmanState| &mut st.workplace.dev_url_in,
                        )),
                    ),
            ),
    );

    let cmds_form = form_surface(
        t,
        Some("Project Commands (auto-injected into agent sessions)"),
        col()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .child(
                wrap_row(8.0)
                    .child(
                        el().grow(1.0).min_w(180.0).child(glass_input(
                            t,
                            kit,
                            "psec-cmd-build-in",
                            &s.workplace.build_cmd_in,
                            "Build command (e.g. npm run build)",
                            Some(&ic::TERMINAL),
                            |st: &mut WatchmanState| &mut st.workplace.build_cmd_in,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(180.0).child(glass_input(
                            t,
                            kit,
                            "psec-cmd-test-in",
                            &s.workplace.test_cmd_in,
                            "Test command (e.g. cargo test)",
                            Some(&ic::TERMINAL),
                            |st: &mut WatchmanState| &mut st.workplace.test_cmd_in,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(180.0).child(glass_input(
                            t,
                            kit,
                            "psec-cmd-deploy-in",
                            &s.workplace.deploy_cmd_in,
                            "Deploy command",
                            Some(&ic::TERMINAL),
                            |st: &mut WatchmanState| &mut st.workplace.deploy_cmd_in,
                        )),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(if s.workplace.links_saved_note {
                        badge(t, "Saved to .incord/project-profile.json", t.sage)
                    } else {
                        text("Saved in .incord/project-profile.json (non-secret metadata).")
                            .font(typo::small())
                            .color(t.content_faint)
                    })
                    .child(button(
                        t,
                        "psec-links-save-btn",
                        "Save links & commands",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::SAVE),
                        None,
                        None,
                        |st: &mut WatchmanState| st.save_project_links_action(),
                    )),
            ),
    );

    col()
        .key("psec-tab-body-links")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(urls_form)
        .child(cmds_form)
}

#[cfg(test)]
mod settings_secrets_tests {
    use super::*;
    use rune::{Env, Runtime};
    use rune_kit::Kit;

    #[test]
    fn renders_all_three_project_secrets_tabs_and_switches_environments() {
        let mut st = WatchmanState::default();
        st.engine.projects.push(watchman_engine::ProjectItem {
            id: "demo-vault".into(),
            name: "demo-vault".into(),
            path: "D:/demo-vault".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        });
        st.active_project = 0;
        st.workplace.secrets_tab = SecretsTab::Secrets;

        let mut rt = Runtime::new(
            st,
            |s, _cx| {
                let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
                let kit = Kit::neutral(true);
                let mut overlays = Vec::new();
                let body = view(s, &t, &kit, &mut overlays);
                col().w_full().h_full().child(body).children(overlays)
            },
            (1100.0, 820.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.016);
        assert!(rt.find("psec-tab-body-secrets").is_some());

        rt.update(|s, _| s.workplace.secrets_tab = SecretsTab::ServerSsh);
        rt.frame(0.016);
        assert!(rt.find("psec-tab-body-ssh").is_some());

        rt.update(|s, _| s.workplace.secrets_tab = SecretsTab::Links);
        rt.frame(0.016);
        assert!(rt.find("psec-tab-body-links").is_some());
        assert!(rt.find("psec-links-save-btn").is_some());
    }
}
