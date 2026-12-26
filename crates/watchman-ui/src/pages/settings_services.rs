//! Settings › Services (`ServicesPage.tsx` port) — organized into 3 compact left-aligned icon tabs:
//! 1. `Incord services`: All 8 Incord services (`Inmem`, `Incode`, `Inbrowse`, `Inagent`, `Insi`,
//!    `Inveda`, `Inlang`, `Manthan`) + `Incu` (`:9189`) with live HTTP probes & Start buttons.
//! 2. `AI providers`: Detected CLI harnesses with exact company SVG icons, model counts, and API Pool.
//! 3. `Software & Host`: OS-probed developer software (`Git`, `Node.js`, `Rust`, `Python`, `Blender`,
//!    `Docker`) with Install-in-Terminal / Download actions + Host Environment & Crash log.

#![forbid(unsafe_code)]

use rune::{El, Icon, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_icon, offline_badge,
    settings_group, settings_row, settings_tabs, status_dot,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{ServicesTab, SettingsSection, WatchmanState};

const SERVICES_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "services",
        label: "Incord services",
        icon: &ic::DATABASE,
        description: Some("All Incord local HTTP daemons and ecosystem services connected to Watchman."),
    },
    SettingsTabDef {
        id: "providers",
        label: "AI providers",
        icon: &ic::SPARKLES,
        description: Some("Detected coding CLI harnesses, model counts, and API key pool status."),
    },
    SettingsTabDef {
        id: "software",
        label: "Software & Host",
        icon: &ic::WRENCH,
        description: Some("Developer software installed on this machine, host specs, and crash log."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let tab_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(settings_tabs(
            t,
            "svc-set",
            &SERVICES_TABS,
            s.workplace.services_tab.id(),
            |s: &mut WatchmanState, id| {
                s.workplace.services_tab = ServicesTab::from_id(id);
            },
        ))
        .child(button(
            t,
            "svc-refresh-all",
            "Refresh All",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Re-probe all Incord HTTP daemons, CLIs, and installed software"),
            |s: &mut WatchmanState| s.refresh_services_page(),
        ));

    let body = match s.workplace.services_tab {
        ServicesTab::Services => incord_services_tab(s, t),
        ServicesTab::Providers => ai_providers_tab(s, t),
        ServicesTab::Software => software_and_host_tab(s, t),
    };

    col()
        .key("page-settings-services")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

fn daemon_online(s: &WatchmanState, id: &str) -> bool {
    if let Some(svc) = s.host.local_services.iter().find(|x| x.name == id) {
        return svc.online;
    }
    match id {
        "inmem" => s.engine.inmem.online,
        "inagent" => s.engine.inagent.online,
        _ => false,
    }
}

fn incord_services_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let incode_installed = s
        .engine
        .agents
        .iter()
        .any(|a| a.name.eq_ignore_ascii_case("incode") && a.installed);
    let inmem_on = daemon_online(s, "inmem");
    let inagent_on = daemon_online(s, "inagent");
    let inbrowse_on = daemon_online(s, "inbrowse");
    let incu_on = daemon_online(s, "incu");
    let insi_on = inmem_on;
    let inveda_on = inmem_on;
    let manthan_on = s
        .providers
        .snapshot
        .api_pool
        .as_ref()
        .is_some_and(|p| {
            p.providers
                .iter()
                .any(|pr| pr.id == "manthan" && (pr.has_free_key || pr.has_paid_key))
        })
        || s.account.snapshot.cloud_signed_in;

    struct SvcRow {
        id: &'static str,
        name: &'static str,
        tagline: &'static str,
        icon: &'static Icon,
        online: bool,
        start_daemon: Option<&'static str>,
        status_note: &'static str,
    }

    let catalog = [
        SvcRow {
            id: "inmem",
            name: "Inmem (:9180)",
            tagline: "Agent memory, Knowledge Graph, DNA & proxy authority (HTTP)",
            icon: &ic::BRAIN,
            online: inmem_on,
            start_daemon: Some("inmem"),
            status_note: if inmem_on { "Connected" } else { "Offline" },
        },
        SvcRow {
            id: "incode",
            name: "Incode",
            tagline: "Coding harness & multi-provider API agent",
            icon: &ic::TERMINAL,
            online: incode_installed,
            start_daemon: None,
            status_note: if incode_installed { "Installed" } else { "Not installed" },
        },
        SvcRow {
            id: "inbrowse",
            name: "Inbrowse (:9187)",
            tagline: "Headless browser REST snapshot & navigation service (HTTP)",
            icon: &ic::GLOBE,
            online: inbrowse_on,
            start_daemon: Some("inbrowse"),
            status_note: if inbrowse_on { "Connected" } else { "Offline" },
        },
        SvcRow {
            id: "inagent",
            name: "Inagent (:9186)",
            tagline: "Personal Assistant, mailbox, outreach, calendar & reminders (HTTP)",
            icon: &ic::BOT,
            online: inagent_on,
            start_daemon: Some("inagent"),
            status_note: if inagent_on { "Connected" } else { "Offline" },
        },
        SvcRow {
            id: "incu",
            name: "Incu (:9189)",
            tagline: "Desktop computer-use automation service (HTTP)",
            icon: &ic::SHIELD,
            online: incu_on,
            start_daemon: Some("incu"),
            status_note: if incu_on { "Connected" } else { "Offline" },
        },
        SvcRow {
            id: "insi",
            name: "Insi",
            tagline: "Intelligent loop, code auditor & guard enforcement",
            icon: &ic::REFRESH,
            online: insi_on,
            start_daemon: None,
            status_note: if insi_on { "Connected" } else { "Needs Inmem" },
        },
        SvcRow {
            id: "manthan",
            name: "Manthan",
            tagline: "Smart model API gateway & cloud routing",
            icon: &ic::GAUGE,
            online: manthan_on,
            start_daemon: None,
            status_note: if manthan_on { "Connected" } else { "Not signed in" },
        },
        SvcRow {
            id: "inveda",
            name: "Inveda",
            tagline: "One-call verified facts, markets, crypto, EDGAR, news & docs (embedded in Inmem)",
            icon: &ic::SPARKLES,
            online: inveda_on,
            start_daemon: None,
            status_note: if inveda_on { "Connected" } else { "Needs Inmem" },
        },
        SvcRow {
            id: "inlang",
            name: "Inlang",
            tagline: "No-code UI synthesis engine",
            icon: &ic::WAND_SPARKLES,
            online: false,
            start_daemon: None,
            status_note: "Coming soon",
        },
    ];

    let rows: Vec<El> = catalog
        .into_iter()
        .map(|svc| {
            let color = if svc.online { t.sage } else { t.content_faint };
            let start_btn = (!svc.online).then_some(svc.start_daemon).flatten().map(|daemon_id| {
                button(
                    t,
                    format!("svc-start-{daemon_id}"),
                    "Start",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::ZAP),
                    None,
                    Some("Start local HTTP service"),
                    move |s: &mut WatchmanState| s.start_companion_service(daemon_id),
                )
            });

            el().key(format!("svc-row-{}", svc.id)).w_full().child(settings_row(
                t,
                svc.name,
                Some(svc.tagline),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, svc.icon, 14.0, color))
                    .children(start_btn)
                    .child(
                        row()
                            .center_y()
                            .gap(5.0)
                            .child(status_dot(color, 6.0, None))
                            .child(badge(t, svc.status_note, color)),
                    ),
            ))
        })
        .collect();

    col()
        .key("svc-tab-body-services")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(settings_group(t, Some("Incord Ecosystem & Local HTTP Services"), rows))
}

fn ai_providers_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut sections = col().key("svc-tab-body-providers").w_full().min_w(0.0).gap(14.0);

    if !s.engine.agents.is_empty() {
        let rows: Vec<El> = s
            .engine
            .agents
            .iter()
            .map(|a| {
                let icon = watchman_icons::resolve_provider(&a.name);
                let color = if a.installed { t.sage } else { t.content_faint };
                el().key(format!("svc-prov-{}", a.name)).w_full().child(settings_row(
                    t,
                    a.label.clone(),
                    Some("Detected via Inmem agents registry"),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(glass_icon(t, icon, 14.0, t.content_secondary))
                        .child(badge(
                            t,
                            if a.installed {
                                format!("{} models", a.models.len())
                            } else {
                                "Not installed".into()
                            },
                            color,
                        )),
                ))
            })
            .collect();
        sections = sections.child(settings_group(t, Some("Detected CLI Harnesses"), rows));
    } else if !s.engine.inmem.online {
        sections = sections.child(glass_card(
            t,
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(offline_badge(t, "svc-offline-badge", "inmem :9180 offline"))
                        .child(
                            text("Start Inmem to inspect installed CLIs and live model lists.")
                                .font(typo::small())
                                .color(t.content_muted),
                        ),
                )
                .child(button(
                    t,
                    "svc-prov-start-inmem",
                    "Start Inmem",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::ZAP),
                    None,
                    None,
                    |s: &mut WatchmanState| s.start_companion_service("inmem"),
                )),
        ));
    }

    if !s.host.cli_versions.is_empty() {
        let cli_rows: Vec<El> = s
            .host
            .cli_versions
            .iter()
            .map(|c| {
                let color = if c.installed { t.sage } else { t.content_faint };
                el().key(format!("svc-cli-ver-{}", c.harness)).w_full().child(settings_row(
                    t,
                    c.label.clone(),
                    Some(c.update_hint),
                    badge(
                        t,
                        if c.installed {
                            c.current_version.clone().unwrap_or_else(|| "Installed".into())
                        } else {
                            "Not installed".into()
                        },
                        color,
                    ),
                ))
            })
            .collect();
        sections = sections.child(settings_group(t, Some("CLI Harness Versions"), cli_rows));
    }

    sections = sections.child(
        row().w_full().justify_end().child(button(
            t,
            "svc-open-providers-btn",
            "Configure Providers & API Keys",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::KEY),
            None,
            None,
            |s: &mut WatchmanState| s.select_settings_section(SettingsSection::Providers),
        )),
    );
    sections
}

fn software_and_host_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut sections = col().key("svc-tab-body-software").w_full().min_w(0.0).gap(14.0);

    let sw_rows: Vec<El> = if s.workplace.software.is_empty() {
        vec![settings_row(
            t,
            if s.workplace.software_loading {
                "Scanning installed developer software…"
            } else {
                "Click Refresh All to scan installed developer software"
            },
            None,
            badge(t, "pending", t.content_faint),
        )]
    } else {
        s.workplace
            .software
            .iter()
            .map(|sw| {
                let sw_icon = match sw.id {
                    "git" => &ic::GIT_BRANCH,
                    "blender" => &ic::PALETTE,
                    "cargo" | "node" | "python" => &ic::TERMINAL,
                    _ => &ic::WRENCH,
                };
                let color = if sw.installed { t.sage } else { t.content_faint };
                let install_btn = (!sw.installed).then(|| {
                    if let Some(cmd) = sw.install_command {
                        let title = format!("Install {}", sw.name);
                        let cmd_s = cmd.to_string();
                        button(
                            t,
                            format!("svc-sw-install-{}", sw.id),
                            "Install",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::TERMINAL),
                            None,
                            Some(cmd),
                            move |s: &mut WatchmanState| {
                                s.settings_open = false;
                                s.run_command_in_top_bar_terminal(None, title.clone(), cmd_s.clone());
                            },
                        )
                    } else {
                        let url = sw.install_page.to_string();
                        button(
                            t,
                            format!("svc-sw-page-{}", sw.id),
                            "Download",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::EXTERNAL_LINK),
                            None,
                            Some(sw.install_page),
                            move |s: &mut WatchmanState| {
                                s.close_settings();
                                s.open_link_in_watchman_browser(url.clone());
                            },
                        )
                    }
                });

                el().key(format!("svc-sw-{}", sw.id)).w_full().child(settings_row(
                    t,
                    sw.name,
                    Some(sw.purpose),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(glass_icon(t, sw_icon, 14.0, color))
                        .children(install_btn)
                        .child(badge(
                            t,
                            if sw.installed {
                                sw.version.clone().unwrap_or_else(|| "Installed".into())
                            } else {
                                "Not installed".into()
                            },
                            color,
                        )),
                ))
            })
            .collect()
    };
    sections = sections.child(settings_group(t, Some("Installed Developer Software"), sw_rows));

    if let Some(ref env) = s.host.host_env {
        sections = sections.child(settings_group(
            t,
            Some("Host Machine & Diagnostics"),
            vec![
                settings_row(
                    t,
                    "Platform",
                    Some("Operating system, CPU architecture, PID, and Watchman version"),
                    text(format!("{} / {} · pid {} · v{}", env.os, env.arch, env.pid, env.version))
                        .font(typo::mono())
                        .color(t.content_muted),
                ),
                settings_row(
                    t,
                    "Crash log",
                    Some("Stored locally in crash-log.json (max 50 entries)"),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(badge(
                            t,
                            format!("{} entries", s.host.crash_entries.len()),
                            if s.host.crash_entries.is_empty() {
                                t.sage
                            } else {
                                t.danger
                            },
                        ))
                        .children((!s.host.crash_entries.is_empty()).then(|| {
                            button(
                                t,
                                "crash-clear",
                                "Clear",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("Clear saved crash entries"),
                                |s: &mut WatchmanState| s.clear_crash_entries(),
                            )
                        })),
                ),
            ],
        ));
    }

    sections
}
