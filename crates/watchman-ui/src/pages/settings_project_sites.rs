//! Settings › Project sites (`ProjectSitesPage.tsx` + `ProjectSitePanel.tsx` port)
//! Organized into 2 compact left-aligned icon tabs:
//! 1. `Project sites`: Per-project cards with editable link slug, Secrets (N) quick jump,
//!    dev command & port, Run in Terminal, Open in Watchman Browser, and LAN / Phone Wi-Fi URL.
//! 2. `Add & Manage`: Saved `project-sites.json` list + custom site creator.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, NoticeKind, SettingsTabDef, badge, button, form_surface, glass_card,
    glass_icon, glass_input, settings_group, settings_row, settings_tabs, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{ProjectSitesTab, WatchmanState};

const SITES_TABS: [SettingsTabDef; 2] = [
    SettingsTabDef {
        id: "sites",
        label: "Project sites",
        icon: &ic::GLOBE,
        description: Some("Run each project's dev server, open it by link name, or preview it on your phone over Wi-Fi."),
    },
    SettingsTabDef {
        id: "manage",
        label: "Add & Manage",
        icon: &ic::PLUS,
        description: Some("Add custom site endpoints or remove saved project-sites.json entries."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(settings_tabs(
            t,
            "psites-set",
            &SITES_TABS,
            s.workplace.sites_tab.id(),
            |s: &mut WatchmanState, id| {
                s.workplace.sites_tab = ProjectSitesTab::from_id(id);
            },
        ))
        .child(button(
            t,
            "psites-refresh-btn",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Re-scan workspace projects and saved project-sites.json"),
            |s: &mut WatchmanState| s.refresh_project_sites_page(),
        ));

    let body = match s.workplace.sites_tab {
        ProjectSitesTab::Sites => sites_cards_tab(s, t, kit),
        ProjectSitesTab::Manage => manage_sites_tab(s, t, kit),
    };

    col()
        .key("page-settings-project-sites")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

fn sites_cards_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let projects = s.workplace_project_options();
    if projects.is_empty() {
        return glass_card(
            t,
            col().w_full().padding(18.0).gap(6.0).child(
                text("Open or add a project first. Its site card will appear here.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        );
    }

    let mut cards = wrap_row(14.0).key("psites-cards-grid");

    for (idx, proj) in projects.into_iter().enumerate() {
        let path_key = proj.path.clone();
        let detected = watchman_engine::detect_project_site_info(&proj.path);
        let secret_count = s.workplace.site_secret_counts.get(&proj.path).copied().unwrap_or(0);

        let (slug_val, port_num, cmd_val) = if let Some(draft) = s.workplace.site_drafts.get(&proj.path) {
            let sl = watchman_engine::slugify_site_name(if draft.name_in.text.trim().is_empty() {
                &proj.name
            } else {
                &draft.name_in.text
            });
            let pt = draft.port_in.text.trim().parse::<u16>().unwrap_or(detected.port);
            (sl, pt, draft.cmd_in.text.clone())
        } else {
            (detected.slug.clone(), detected.port, detected.command.clone())
        };

        let local_url = format!("http://127.0.0.1:{port_num}");
        let named_url = format!("http://{slug_val}.localhost:{port_num}");
        let lan_url = watchman_engine::project_site_lan_url(port_num);

        let path_for_secrets = path_key.clone();
        let path_for_folder = path_key.clone();
        let path_for_edit = path_key.clone();
        let path_for_run = path_key.clone();
        let url_for_browser = local_url.clone();
        let lan_for_copy = lan_url.clone();
        let is_editing = s.workplace.editing_site_path.as_deref() == Some(proj.path.as_str());

        let header = row()
            .w_full()
            .min_w(0.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, &ic::GLOBE, 15.0, t.accent))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(text(proj.name.clone()).font(typo::title()).color(t.content))
                            .child(
                                text(proj.path.clone())
                                    .font(typo::mono())
                                    .color(t.content_faint)
                                    .wrap(),
                            ),
                    ),
            )
            .child(
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(button(
                        t,
                        format!("psite-secrets-{idx}"),
                        if secret_count > 0 {
                            format!("Secrets ({secret_count})")
                        } else {
                            "Secrets".into()
                        },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::KEY),
                        None,
                        Some("Manage this project's secrets, .env files, and SSH server"),
                        move |s: &mut WatchmanState| s.open_project_secrets_for(path_for_secrets.clone()),
                    ))
                    .child(button(
                        t,
                        format!("psite-edit-{idx}"),
                        if is_editing { "Cancel" } else { "Edit" },
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Edit link name, port, and dev command"),
                        move |s: &mut WatchmanState| {
                            if s.workplace.editing_site_path.as_deref() == Some(path_for_edit.as_str()) {
                                s.workplace.editing_site_path = None;
                            } else {
                                s.begin_edit_project_site(path_for_edit.clone());
                            }
                        },
                    ))
                    .child(button(
                        t,
                        format!("psite-folder-{idx}"),
                        "",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::FOLDER_OPEN),
                        None,
                        Some("Open project folder"),
                        move |_s: &mut WatchmanState| {
                            let _ = watchman_engine::open_folder_in_explorer(&path_for_folder);
                        },
                    )),
            );

        let inputs_row = if is_editing {
            col()
                .key(format!("psite-editor-{idx}"))
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .gap(8.0)
                        .center_y()
                        .child(
                            el().grow(1.0).min_w(0.0).child(glass_input(
                                t,
                                kit,
                                "psite-edit-name-in",
                                &s.workplace.edit_site_name_in,
                                "Link name (slug)",
                                Some(&ic::LINK2),
                                |s: &mut WatchmanState| &mut s.workplace.edit_site_name_in,
                            )),
                        )
                        .child(
                            el().w(84.0).child(glass_input(
                                t,
                                kit,
                                "psite-edit-port-in",
                                &s.workplace.edit_site_port_in,
                                "Port",
                                None,
                                |s: &mut WatchmanState| &mut s.workplace.edit_site_port_in,
                            )),
                        )
                        .child(button(
                            t,
                            "psite-edit-save-btn",
                            "Save",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::SAVE),
                            None,
                            Some("Save site link name, port, and command"),
                            |s: &mut WatchmanState| s.save_editing_project_site(),
                        )),
                )
                .child(
                    el().w_full().min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "psite-edit-cmd-in",
                        &s.workplace.edit_site_cmd_in,
                        "Dev server command (e.g. npm run dev)",
                        Some(&ic::TERMINAL),
                        |s: &mut WatchmanState| &mut s.workplace.edit_site_cmd_in,
                    )),
                )
        } else {
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(badge(t, detected.detected_kind.clone(), t.content_muted))
                .child(text(cmd_val).font(typo::mono()).color(t.content_secondary).truncate())
        };

        let urls_and_actions = col()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .child(
                wrap_row(6.0)
                    .child(badge(t, named_url, t.accent))
                    .child(badge(t, format!("Phone Wi-Fi: {lan_url}"), t.sage)),
            )
            .child(
                wrap_row(8.0)
                    .child(button(
                        t,
                        format!("psite-run-{idx}"),
                        "Run in Terminal",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::TERMINAL),
                        None,
                        Some("Start this project's dev server in a Watchman terminal"),
                        move |s: &mut WatchmanState| s.run_project_site_in_terminal(path_for_run.clone()),
                    ))
                    .child(button(
                        t,
                        format!("psite-open-browser-{idx}"),
                        "Open in Browser",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::GLOBE),
                        None,
                        Some("Open inside Watchman's built-in browser"),
                        move |s: &mut WatchmanState| {
                            s.open_project_site_in_browser(url_for_browser.clone());
                        },
                    ))
                    .child(button(
                        t,
                        format!("psite-copy-lan-{idx}"),
                        "Copy Phone URL",
                        ButtonKind::Ghost,
                        ButtonSize::Sm,
                        Some(&ic::COPY),
                        None,
                        Some("Copy Wi-Fi LAN URL to open on your phone"),
                        move |s: &mut WatchmanState| {
                            let _ = watchman_engine::copy_to_clipboard(&lan_for_copy);
                            s.push_notice(
                                NoticeKind::Success,
                                "Phone URL copied",
                                Some(lan_for_copy.clone()),
                                Some("sites"),
                            );
                        },
                    )),
            );

        cards = cards.child(
            el().key(format!("psite-card-{idx}"))
                .grow(1.0)
                .min_w(320.0)
                .child(glass_card(
                    t,
                    col()
                        .w_full()
                        .min_w(0.0)
                        .padding(14.0)
                        .gap(12.0)
                        .child(header)
                        .child(inputs_row)
                        .child(urls_and_actions),
                )),
        );
    }

    cards
}

fn manage_sites_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = s
        .host
        .project_sites
        .iter()
        .map(|site| {
            let sid = site.id.clone();
            let lan_url = watchman_engine::project_site_lan_url(site.port);
            let local_url = format!("http://127.0.0.1:{}", site.port);
            el().key(format!("psite-saved-{}", site.id)).w_full().child(settings_row(
                t,
                site.name.clone(),
                Some(if site.command.is_empty() {
                    site.project_path.as_str()
                } else {
                    site.command.as_str()
                }),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, lan_url, t.sage))
                    .child(button(
                        t,
                        format!("site-open-{}", site.id),
                        "Open",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::GLOBE),
                        None,
                        None,
                        move |s: &mut WatchmanState| s.open_project_site_in_browser(local_url.clone()),
                    ))
                    .child(button(
                        t,
                        format!("site-del-{}", site.id),
                        "Remove",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        Some(&ic::TRASH2),
                        None,
                        None,
                        move |s: &mut WatchmanState| s.remove_project_site_item(sid.clone()),
                    )),
            ))
        })
        .collect();

    let list = if rows.is_empty() {
        form_surface(
            t,
            Some("Saved Project Sites (project-sites.json)"),
            text("No custom project sites saved yet.")
                .font(typo::small())
                .color(t.content_muted),
        )
    } else {
        settings_group(t, Some("Saved Project Sites (project-sites.json)"), rows)
    };

    let add_form = form_surface(
        t,
        Some("Add Custom Project Site"),
        wrap_row(8.0)
            .child(
                el().w(180.0).child(glass_input(
                    t,
                    kit,
                    "site-name-in",
                    &s.host.site_name_input,
                    "Site slug / name",
                    Some(&ic::LINK2),
                    |s: &mut WatchmanState| &mut s.host.site_name_input,
                )),
            )
            .child(
                el().w(100.0).child(glass_input(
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
                el().grow(1.0).min_w(200.0).child(glass_input(
                    t,
                    kit,
                    "site-cmd-in",
                    &s.host.site_cmd_input,
                    "Dev command (e.g. npm run dev)",
                    Some(&ic::TERMINAL),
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
            )),
    );

    col()
        .key("psites-tab-body-manage")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(add_form)
        .child(list)
}
