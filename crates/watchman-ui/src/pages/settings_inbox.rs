//! Settings › Inbox — exact 1:1 port of `InboxSettings.tsx`, `ProjectNotificationSettings.tsx`,
//! `GithubConnect.tsx` (synced with Connectors GitHub account!), `JiraSettings.tsx`,
//! `LinearSettings.tsx`, and `TokenConnectionSettings.tsx`.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::NOTIFICATION_CATEGORY_SPECS;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_icon, glass_input,
    settings_group, settings_row, settings_tabs, toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{InboxSettingsTab, SettingsSection, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tabs = [
        SettingsTabDef {
            id: "notifications",
            label: "Notifications",
            icon: &ic::BELL,
            description: Some("Per-project sounds, banners, and sidebar notification categories."),
        },
        SettingsTabDef {
            id: "github",
            label: "GitHub",
            icon: &ic::GITHUB,
            description: Some("Pull requests, reviews, and issues — synced with Connectors and GitHub CLI."),
        },
        SettingsTabDef {
            id: "gitlab",
            label: "GitLab",
            icon: &ic::GIT_PULL_REQUEST,
            description: Some("Merge requests from GitLab.com or a self-managed instance."),
        },
        SettingsTabDef {
            id: "azuredevops",
            label: "ADO",
            icon: &ic::GIT_BRANCH,
            description: Some("Pull requests and Boards work items from your ADO organization."),
        },
        SettingsTabDef {
            id: "jira",
            label: "Jira",
            icon: &ic::INBOX,
            description: Some("Jira Cloud issues from the projects you pick."),
        },
        SettingsTabDef {
            id: "linear",
            label: "Linear",
            icon: &ic::LAYERS,
            description: Some("Issues assigned to you, from the teams you pick."),
        },
    ];

    let tab_bar = settings_tabs(
        t,
        "inbox-set",
        &tabs,
        s.wp_pages.inbox_tab.id(),
        |st: &mut WatchmanState, id| {
            st.wp_pages.inbox_tab = InboxSettingsTab::from_id(id);
        },
    );

    let body = match s.wp_pages.inbox_tab {
        InboxSettingsTab::Notifications => notifications_tab(s, t),
        InboxSettingsTab::Github => github_tab(s, t, kit),
        InboxSettingsTab::Gitlab => gitlab_tab(s, t, kit),
        InboxSettingsTab::Ado => ado_tab(s, t, kit),
        InboxSettingsTab::Jira => jira_tab(s, t, kit),
        InboxSettingsTab::Linear => linear_tab(s, t, kit),
    };

    col()
        .key("settings-inbox")
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

/* ── Tab 1: Project Notifications (`ProjectNotificationSettings.tsx` 1:1) ─── */

fn notifications_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut projects: Vec<(String, String)> = s
        .engine
        .projects
        .iter()
        .map(|p| (p.path.clone(), p.name.clone()))
        .collect();
    projects.sort_by_key(|a| a.1.to_ascii_lowercase());

    let header = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(text("Project notifications").font(typo::title()).color(t.content))
                .child(
                    text("Choose sounds, banners and sidebar indicators by category. Mute pauses them without changing your choices.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                ),
        )
        .children((!projects.is_empty()).then(|| {
            button(
                t,
                "inbox-notif-select-mode",
                if s.wp_pages.notif_selecting { "Done" } else { "Select projects" },
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.wp_pages.notif_selecting = !st.wp_pages.notif_selecting;
                    st.wp_pages.notif_selected.clear();
                },
            )
        }));

    let mut rows: Vec<El> = Vec::new();
    if projects.is_empty() {
        rows.push(col().w_full().padding(14.0).child(
            text("Open a project or connect an Inbox provider to configure its notifications.")
                .font(typo::small())
                .color(t.content_muted),
        ));
    } else {
        if s.wp_pages.notif_selecting {
            let all_ids: Vec<String> = projects.iter().map(|(p, _)| p.clone()).collect();
            let all_selected = !all_ids.is_empty()
                && all_ids.iter().all(|id| s.wp_pages.notif_selected.contains(id));
            let sel_ids = s.wp_pages.notif_selected.clone();
            let sel_ids_unmute = sel_ids.clone();
            let all_ids_toggle = all_ids.clone();
            rows.push(
                row()
                    .w_full()
                    .min_w(0.0)
                    .padding(12.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(button(
                        t,
                        "inbox-notif-select-all",
                        if all_selected {
                            "Deselect all"
                        } else if sel_ids.is_empty() {
                            "Select all projects"
                        } else {
                            "Select all"
                        },
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if all_selected {
                                st.wp_pages.notif_selected.clear();
                            } else {
                                st.wp_pages.notif_selected = all_ids_toggle.clone();
                            }
                        },
                    ))
                    .children((!sel_ids.is_empty()).then(|| {
                        row()
                            .gap(6.0)
                            .child(badge(t, format!("{} selected", sel_ids.len()), t.accent))
                            .child(button(
                                t,
                                "inbox-notif-bulk-mute",
                                "Mute selected",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::BELL_OFF),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.toggle_project_notif_mute_action(sel_ids.clone(), true);
                                },
                            ))
                            .child(button(
                                t,
                                "inbox-notif-bulk-unmute",
                                "Unmute",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::BELL),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.toggle_project_notif_mute_action(sel_ids_unmute.clone(), false);
                                },
                            ))
                    })),
            );
        }

        for (idx, (path, name)) in projects.into_iter().enumerate() {
            let rule = s.wp_pages.notif_rules.get(&path).cloned().unwrap_or_default();
            let total_cats = NOTIFICATION_CATEGORY_SPECS.len();
            let enabled_cats = NOTIFICATION_CATEGORY_SPECS
                .iter()
                .filter(|(cid, _)| !rule.disabled_categories.iter().any(|d| d == cid))
                .count();
            let summary = if rule.muted {
                "Local project · All notifications paused".to_string()
            } else if enabled_cats == total_cats {
                "Local project · All categories enabled".to_string()
            } else {
                format!("Local project · {enabled_cats} of {total_cats} enabled")
            };
            let is_expanded = s.wp_pages.notif_expanded.as_deref() == Some(path.as_str());
            let is_sel = s.wp_pages.notif_selected.contains(&path);
            let p_sel = path.clone();
            let p_exp = path.clone();
            let p_mute = path.clone();
            let next_muted = !rule.muted;

            let mut item = col().w_full().min_w(0.0).child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .padding(12.0)
                    .center_y()
                    .gap(10.0)
                    .children(s.wp_pages.notif_selecting.then(|| {
                        button(
                            t,
                            format!("inbox-notif-sel-{idx}"),
                            if is_sel { "Selected" } else { "Select" },
                            if is_sel { ButtonKind::Primary } else { ButtonKind::Ghost },
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                if let Some(pos) = st.wp_pages.notif_selected.iter().position(|x| x == &p_sel) {
                                    st.wp_pages.notif_selected.remove(pos);
                                } else {
                                    st.wp_pages.notif_selected.push(p_sel.clone());
                                }
                            },
                        )
                    }))
                    .child(glass_icon(t, &ic::FOLDER, 14.0, t.content_muted))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(text(name).font(typo::body_medium()).color(t.content).truncate())
                            .child(text(summary).font(typo::small()).color(t.content_muted).truncate()),
                    )
                    .child(button(
                        t,
                        format!("inbox-notif-mute-{idx}"),
                        if rule.muted { "Unmute" } else { "Mute" },
                        if rule.muted { ButtonKind::Secondary } else { ButtonKind::Ghost },
                        ButtonSize::Xs,
                        Some(if rule.muted { &ic::BELL } else { &ic::BELL_OFF }),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.toggle_project_notif_mute_action(vec![p_mute.clone()], next_muted);
                        },
                    ))
                    .child(button(
                        t,
                        format!("inbox-notif-exp-{idx}"),
                        if is_expanded { "Hide" } else { "Categories" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if st.wp_pages.notif_expanded.as_deref() == Some(p_exp.as_str()) {
                                st.wp_pages.notif_expanded = None;
                            } else {
                                st.wp_pages.notif_expanded = Some(p_exp.clone());
                            }
                        },
                    )),
            );

            if is_expanded {
                let mut cat_col = col()
                    .w_full()
                    .min_w(0.0)
                    .px(16.0)
                    .pb(12.0)
                    .gap(6.0);
                for (cid, clabel) in NOTIFICATION_CATEGORY_SPECS {
                    let on = !rule.disabled_categories.iter().any(|d| d == cid);
                    let p_cat = path.clone();
                    let cid_s = *cid;
                    cat_col = cat_col.child(settings_row(
                        t,
                        *clabel,
                        None,
                        toggle(
                            t,
                            format!("inbox-notif-cat-{idx}-{cid}"),
                            *clabel,
                            on,
                            move |st: &mut WatchmanState, _| {
                                st.toggle_project_notif_category_action(p_cat.clone(), cid_s);
                            },
                        ),
                    ));
                }
                item = item.child(cat_col);
            }
            rows.push(item);
        }
    }

    col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(header)
        .child(settings_group(t, None, rows))
}

/* ── Tab 2: GitHub (`GithubConnect.tsx` synced with Connectors + `gh` CLI) ── */

fn github_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    // Also inspect live Connectors state in memory so connecting GitHub in Connectors immediately
    // reflects here even before a manual refresh!
    let conn_oauth_gh = s
        .conn
        .oauth_statuses
        .iter()
        .find(|o| o.provider.eq_ignore_ascii_case("github") && o.connected);
    let conn_pat_gh = s
        .host
        .connectors
        .iter()
        .find(|c| c.kind.eq_ignore_ascii_case("github"));

    let mut gh = s.wp_pages.github_account.clone();
    // Connectors GitHub account (OAuth or PAT) always syncs directly into Inbox › GitHub
    // and takes priority over fallback `gh_cli` detection so both pages show the exact same account.
    if !gh.connected || gh.source == "gh_cli" {
        if let Some(oauth) = conn_oauth_gh {
            gh.connected = true;
            gh.login = oauth.account_label.clone();
            gh.source = "connector".into();
        } else if let Some(pat) = conn_pat_gh {
            gh.connected = true;
            gh.login = pat
                .settings
                .get("account")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| Some(pat.label.clone()));
            gh.source = "connector".into();
        }
    }

    let mut gh_rows: Vec<El> = Vec::new();
    if gh.connected {
        let login = gh.login.clone().unwrap_or_else(|| "connected".into());
        let handle = if login.starts_with('@') { login } else { format!("@{login}") };
        let source_tag = match gh.source.as_str() {
            "connector" => "via Connectors",
            "gh_cli" => "via GitHub CLI",
            "env" => "via Environment",
            _ => "via Incord Engine",
        };
        let mut actions = wrap_row(6.0)
            .child(badge(t, source_tag, t.sage));
        if gh.source == "connector" {
            actions = actions.child(button(
                t,
                "inbox-gh-open-connectors",
                "Manage in Connectors",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::PLUG),
                None,
                None,
                |st: &mut WatchmanState| st.open_settings(SettingsSection::Connectors),
            ));
        }
        if gh.source != "gh_cli" && gh.source != "env" {
            actions = actions.child(button(
                t,
                "inbox-gh-disconnect",
                "Disconnect",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.inbox_github_disconnect_action(),
            ));
        }
        gh_rows.push(settings_row(
            t,
            format!("Connected as {handle}"),
            Some("Shared automatically with Connectors, Inbox PR checks, and the Code Auditor."),
            actions,
        ));
    } else if let Some(ref code) = gh.signin {
        let uc = code.user_code.clone();
        let uri = code.verification_uri.clone();
        gh_rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(10.0)
                .child(
                    text("Enter this code on GitHub to finish signing in:")
                        .font(typo::small())
                        .color(t.content_secondary),
                )
                .child(
                    row()
                        .center_y()
                        .gap(10.0)
                        .child(text(code.user_code.clone()).font(typo::title()).color(t.accent))
                        .child(button(
                            t,
                            "inbox-gh-copy-code",
                            "Copy code",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::COPY),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                let _ = watchman_engine::copy_to_clipboard(&uc);
                                st.wp_pages.github_note = Some("Copied GitHub device code.".into());
                            },
                        ))
                        .child(button(
                            t,
                            "inbox-gh-open-verify",
                            "Open GitHub",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::EXTERNAL_LINK),
                            None,
                            None,
                            move |_: &mut WatchmanState| {
                                let _ = watchman_engine::open_external_url(&uri);
                            },
                        ))
                        .child(button(
                            t,
                            "inbox-gh-poll-btn",
                            "I've authorized",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.inbox_github_poll_device_action(),
                        )),
                ),
        );
    } else {
        gh_rows.push(settings_row(
            t,
            "Connect GitHub",
            Some("Sign in via Connectors OAuth, GitHub App device flow, or a personal access token."),
            wrap_row(6.0)
                .child(button(
                    t,
                    "inbox-gh-connect-oauth",
                    "Connect via Connectors",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::GITHUB),
                    None,
                    Some("One-click GitHub OAuth shared with Connectors & Inbox"),
                    |st: &mut WatchmanState| st.open_oauth_connect_action("github"),
                ))
                .children(gh.client_id_set.then(|| {
                    button(
                        t,
                        "inbox-gh-device-start",
                        "Device sign-in",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.inbox_github_start_device_action(),
                    )
                }))
                .child(button(
                    t,
                    "inbox-gh-use-token-toggle",
                    "Use token",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::KEY),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.wp_pages.github_token_open = !st.wp_pages.github_token_open;
                    },
                )),
        ));
        if s.wp_pages.github_token_open {
            gh_rows.push(
                row()
                    .w_full()
                    .min_w(0.0)
                    .padding(12.0)
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "inbox-gh-token-in",
                        &s.wp_pages.github_token_in,
                        "ghp_… or github_pat_…",
                        Some(&ic::KEY),
                        |st: &mut WatchmanState| &mut st.wp_pages.github_token_in,
                    )))
                    .child(button(
                        t,
                        "inbox-gh-token-save",
                        "Save token",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.inbox_github_save_token_action(),
                    )),
            );
        }
    }

    if let Some(ref note) = s.wp_pages.github_note {
        gh_rows.push(col().w_full().px(14.0).pb(12.0).child(
            text(note.clone()).font(typo::small()).color(t.skill).wrap(),
        ));
    }
    if let Some(ref install_url) = gh.install_url {
        let u = install_url.clone();
        gh_rows.push(settings_row(
            t,
            "Incord GitHub App",
            Some("Issues and pull requests are created only on repositories where the app is installed."),
            button(
                t,
                "inbox-gh-install-app",
                "Install incordai on repos",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::EXTERNAL_LINK),
                None,
                None,
                move |_: &mut WatchmanState| {
                    let _ = watchman_engine::open_external_url(&u);
                },
            ),
        ));
    }

    // Section 2: GitHub CLI (Inbox)
    let cli = &s.wp_pages.github_cli;
    let (cli_lbl, cli_col, cli_desc) = if !s.wp_pages.github_checked {
        ("Not checked", t.content_faint, "Click Check again to verify your GitHub CLI status.")
    } else if cli.connected {
        ("Connected", t.sage, "GitHub CLI is installed and authenticated. Watchman uses it for GitHub inbox items.")
    } else if cli.installed {
        ("Sign in required", t.skill, "Run gh auth login in a terminal, complete the sign-in flow, then check again.")
    } else {
        ("Not installed", t.content_muted, "Install GitHub CLI from cli.github.com, run gh auth login, then check again.")
    };

    let cli_card = settings_group(
        t,
        Some("GitHub CLI (Inbox)"),
        vec![settings_row(
            t,
            "Connection",
            Some(cli_desc),
            wrap_row(6.0)
                .child(badge(t, cli_lbl, cli_col))
                .children((s.wp_pages.github_checked && !cli.installed).then(|| {
                    button(
                        t,
                        "inbox-gh-cli-guide",
                        "Installation guide",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::EXTERNAL_LINK),
                        None,
                        None,
                        |_: &mut WatchmanState| {
                            let _ = watchman_engine::open_external_url("https://cli.github.com/");
                        },
                    )
                }))
                .child(button(
                    t,
                    "inbox-gh-cli-check",
                    "Check again",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH),
                    None,
                    None,
                    |st: &mut WatchmanState| st.refresh_inbox_settings_action(),
                )),
        )],
    );

    col()
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(settings_group(t, Some("GitHub"), gh_rows))
        .child(cli_card)
}

/* ── Tab 3: GitLab (`TokenUrlConnection` 1:1) ─────────────────────────────── */

fn gitlab_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let st = &s.wp_pages.gitlab_status;
    let mut rows = Vec::new();
    if st.connected {
        let sub = match &st.account_hint {
            Some(u) => format!("{} ({u})", st.url),
            None => st.url.clone(),
        };
        rows.push(settings_row(
            t,
            "Connected to GitLab",
            Some(sub.as_str()),
            button(
                t,
                "inbox-gitlab-disconnect",
                "Disconnect",
                ButtonKind::Danger,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.inbox_gitlab_disconnect_action(),
            ),
        ));
    } else {
        rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(10.0)
                .child(
                    text("Connect GitLab.com or a self-managed GitLab instance. Use a personal access token with API access; the token is kept in your system's Vault and Disconnect deletes it.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                )
                .child(glass_input(
                    t,
                    kit,
                    "inbox-gitlab-url-in",
                    &s.wp_pages.gitlab_url_in,
                    "https://gitlab.com",
                    Some(&ic::GLOBE),
                    |st: &mut WatchmanState| &mut st.wp_pages.gitlab_url_in,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "inbox-gitlab-tok-in",
                    &s.wp_pages.gitlab_token_in,
                    "glpat-…",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.wp_pages.gitlab_token_in,
                ))
                .children(s.wp_pages.gitlab_err.as_ref().map(|e| {
                    text(e.clone()).font(typo::small()).color(t.danger).wrap()
                }))
                .child(row().justify_end().child(button(
                    t,
                    "inbox-gitlab-connect",
                    "Connect",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::CHECK),
                    None,
                    None,
                    |st: &mut WatchmanState| st.inbox_gitlab_connect_action(),
                ))),
        );
    }
    settings_group(t, Some("GitLab"), rows)
}

/* ── Tab 4: Azure DevOps / ADO (`TokenUrlConnection` 1:1) ─────────────────── */

fn ado_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let st = &s.wp_pages.ado_status;
    let mut rows = Vec::new();
    if st.connected {
        rows.push(settings_row(
            t,
            "Connected to Azure DevOps",
            Some(st.url.as_str()),
            button(
                t,
                "inbox-ado-disconnect",
                "Disconnect",
                ButtonKind::Danger,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.inbox_ado_disconnect_action(),
            ),
        ));
    } else {
        rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(10.0)
                .child(
                    text("Connect your ADO organization with a personal access token (Boards + Repos read & write for comments). Disconnect deletes the saved token.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                )
                .child(glass_input(
                    t,
                    kit,
                    "inbox-ado-url-in",
                    &s.wp_pages.ado_url_in,
                    "https://dev.azure.com/myorg",
                    Some(&ic::GLOBE),
                    |st: &mut WatchmanState| &mut st.wp_pages.ado_url_in,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "inbox-ado-tok-in",
                    &s.wp_pages.ado_token_in,
                    "PAT…",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.wp_pages.ado_token_in,
                ))
                .children(s.wp_pages.ado_err.as_ref().map(|e| {
                    text(e.clone()).font(typo::small()).color(t.danger).wrap()
                }))
                .child(row().justify_end().child(button(
                    t,
                    "inbox-ado-connect",
                    "Connect",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::CHECK),
                    None,
                    None,
                    |st: &mut WatchmanState| st.inbox_ado_connect_action(),
                ))),
        );
    }
    settings_group(t, Some("ADO"), rows)
}

/* ── Tab 5: Jira Cloud (`JiraSettings.tsx` 1:1) ───────────────────────────── */

fn jira_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let st = &s.wp_pages.jira_status;
    let mut rows = Vec::new();
    if st.connected {
        rows.push(settings_row(
            t,
            st.site.clone(),
            Some(st.email.as_str()),
            wrap_row(6.0)
                .child(button(
                    t,
                    "inbox-jira-refresh-proj",
                    "Refresh projects",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH),
                    None,
                    None,
                    |st: &mut WatchmanState| st.refresh_inbox_settings_action(),
                ))
                .child(button(
                    t,
                    "inbox-jira-disconnect",
                    "Disconnect",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.inbox_jira_disconnect_action(),
                )),
        ));
        if !s.wp_pages.jira_projects.is_empty() {
            for p in &s.wp_pages.jira_projects {
                let checked = !s
                    .wp_pages
                    .tracker_hidden
                    .hidden_jira_project_ids
                    .contains(&p.id);
                let pid = p.id.clone();
                rows.push(settings_row(
                    t,
                    format!("{} ({})", p.name, p.key),
                    Some("Unchecked projects stay out of the inbox."),
                    toggle(
                        t,
                        format!("inbox-jira-proj-{}", p.id),
                        p.name.clone(),
                        checked,
                        move |st: &mut WatchmanState, _| st.inbox_jira_toggle_project_action(pid.clone()),
                    ),
                ));
            }
        }
    } else {
        rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(10.0)
                .child(
                    text("Connect your Jira Cloud site using your Atlassian email and an API token without scopes. Disconnect deletes the saved credentials.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                )
                .child(glass_input(
                    t,
                    kit,
                    "inbox-jira-site-in",
                    &s.wp_pages.jira_site_in,
                    "yourteam.atlassian.net",
                    Some(&ic::GLOBE),
                    |st: &mut WatchmanState| &mut st.wp_pages.jira_site_in,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "inbox-jira-email-in",
                    &s.wp_pages.jira_email_in,
                    "you@example.com",
                    Some(&ic::MAIL),
                    |st: &mut WatchmanState| &mut st.wp_pages.jira_email_in,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "inbox-jira-tok-in",
                    &s.wp_pages.jira_token_in,
                    "Jira API token",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.wp_pages.jira_token_in,
                ))
                .children(s.wp_pages.jira_err.as_ref().map(|e| {
                    text(e.clone()).font(typo::small()).color(t.danger).wrap()
                }))
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(button(
                            t,
                            "inbox-jira-create-tok",
                            "Create API token",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::EXTERNAL_LINK),
                            None,
                            None,
                            |_: &mut WatchmanState| {
                                let _ = watchman_engine::open_external_url(
                                    "https://id.atlassian.com/manage-profile/security/api-tokens",
                                );
                            },
                        ))
                        .child(button(
                            t,
                            "inbox-jira-connect",
                            "Connect",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.inbox_jira_connect_action(),
                        )),
                ),
        );
    }
    settings_group(t, Some("Jira"), rows)
}

/* ── Tab 6: Linear (`LinearSettings.tsx` 1:1) ─────────────────────────────── */

fn linear_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let mut rows = Vec::new();
    if s.wp_pages.linear_connected {
        rows.push(settings_row(
            t,
            "API key",
            Some("Connected to Linear. Disconnect deletes your saved API key."),
            button(
                t,
                "inbox-linear-disconnect",
                "Disconnect",
                ButtonKind::Danger,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.inbox_linear_disconnect_action(),
            ),
        ));
        if !s.wp_pages.linear_teams.is_empty() {
            for tm in &s.wp_pages.linear_teams {
                let checked = !s
                    .wp_pages
                    .tracker_hidden
                    .hidden_linear_team_ids
                    .contains(&tm.id);
                let tid = tm.id.clone();
                rows.push(settings_row(
                    t,
                    if tm.key.is_empty() {
                        tm.name.clone()
                    } else {
                        format!("{} ({})", tm.name, tm.key)
                    },
                    Some("Unchecked teams stay out of the inbox."),
                    toggle(
                        t,
                        format!("inbox-linear-team-{}", tm.id),
                        tm.name.clone(),
                        checked,
                        move |st: &mut WatchmanState, _| st.inbox_linear_toggle_team_action(tid.clone()),
                    ),
                ));
            }
        }
    } else {
        rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .padding(14.0)
                .gap(10.0)
                .child(
                    text("Create a personal API key in Linear → Settings → Security & Access. Disconnect deletes it.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                )
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "inbox-linear-tok-in",
                            &s.wp_pages.linear_token_in,
                            "lin_api_…",
                            Some(&ic::KEY),
                            |st: &mut WatchmanState| &mut st.wp_pages.linear_token_in,
                        )))
                        .child(button(
                            t,
                            "inbox-linear-connect",
                            "Connect",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.inbox_linear_connect_action(),
                        )),
                )
                .children(s.wp_pages.linear_err.as_ref().map(|e| {
                    text(e.clone()).font(typo::small()).color(t.danger).wrap()
                })),
        );
    }

    let _ = glass_card;
    settings_group(t, Some("Linear"), rows)
}
