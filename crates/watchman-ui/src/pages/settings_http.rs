//! Live HTTP-only Settings panels (`0 MCP`) wired directly to `watchman-engine`:
//! - `Services`: all 4 local Incord daemons (`inmem :9180`, `inagent :9186`, `inbrowse :9187`, `incu :9189`), host env, crash log
//! - `Connectors`: `connectors.json` + scoped `vault` secrets
//! - `Agents`: live running agents, Orchestrator runs (Pause/Resume/Stop), proposals
//! - `Skills`: live `GET /memory/skills` & `GET /memory/tasks`
//! - `Phones`: paired devices store (digest-only tokens) & RPC method catalog

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::DeviceAccess;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_card, glass_input, segment_button,
    segmented_tray, settings_group, settings_row, status_dot,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

/// All 4 local Incord HTTP daemons + host environment + crash log.
pub fn services_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let services: Vec<(&'static str, u16, &'static str, bool)> = if !s.host.local_services.is_empty()
    {
        s.host
            .local_services
            .iter()
            .map(|svc| {
                let (label, desc): (&'static str, &'static str) = match svc.name.as_str() {
                    "inmem" => (
                        "inmem (:9180)",
                        "Memory engine, Knowledge Graph, Proxy authority, DNA & agent registry (HTTP)",
                    ),
                    "inagent" => (
                        "inagent (:9186)",
                        "Personal Assistant, mailbox, outreach pipeline, calendar & reminders (HTTP)",
                    ),
                    "inbrowse" => (
                        "inbrowse (:9187)",
                        "Headless browser REST snapshot & navigation API (HTTP, 0 MCP)",
                    ),
                    _ => (
                        "incu (:9189)",
                        "Desktop computer-use HTTP service (HTTP, 0 MCP)",
                    ),
                };
                (label, svc.port, desc, svc.online)
            })
            .collect()
    } else {
        vec![
            (
                "inmem (:9180)",
                9180,
                "Memory engine, Knowledge Graph, Proxy authority, DNA & agent registry (HTTP)",
                s.engine.inmem.online,
            ),
            (
                "inagent (:9186)",
                9186,
                "Personal Assistant, mailbox, outreach pipeline, calendar & reminders (HTTP)",
                s.engine.inagent.online,
            ),
            (
                "inbrowse (:9187)",
                9187,
                "Headless browser REST snapshot & navigation API (HTTP, 0 MCP)",
                false,
            ),
            (
                "incu (:9189)",
                9189,
                "Desktop computer-use HTTP service (HTTP, 0 MCP)",
                false,
            ),
        ]
    };

    let rows: Vec<El> = services
        .into_iter()
        .map(|(label, port, desc, online)| {
            let svc_id: &'static str = match port {
                9180 => "inmem",
                9186 => "inagent",
                9187 => "inbrowse",
                _ => "incu",
            };
            let color = if online { t.sage } else { t.content_faint };
            settings_row(
                t,
                label,
                Some(desc),
                row()
                    .center_y()
                    .gap(8.0)
                    .children((!online).then(|| {
                        button(
                            t,
                            format!("svc-start-{svc_id}"),
                            "Start",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::ZAP),
                            None,
                            Some("Start local HTTP service"),
                            move |s: &mut WatchmanState| s.start_companion_service(svc_id),
                        )
                    }))
                    .child(
                        row()
                            .center_y()
                            .gap(5.0)
                            .child(status_dot(color, 6.0, None))
                            .child(badge(t, if online { "Live" } else { "Offline" }, color)),
                    ),
            )
        })
        .collect();

    let mut out = col()
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Incord Local HTTP Services (0 MCP)"), rows));

    if let Some(ref env) = s.host.host_env {
        out = out.child(settings_group(
            t,
            Some("Host Environment"),
            vec![
                settings_row(
                    t,
                    "Platform",
                    Some("Operating system, architecture, PID, and Watchman build version"),
                    text(format!("{} / {} · pid {} · v{}", env.os, env.arch, env.pid, env.version))
                        .font(typo::mono())
                        .color(t.content_muted),
                ),
                settings_row(
                    t,
                    "Installed CLIs",
                    Some("Local CLI harnesses found on PATH"),
                    text(if env.installed_clis.is_empty() {
                        "None".to_string()
                    } else {
                        env.installed_clis.join(", ")
                    })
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

    if !s.host.cli_versions.is_empty() {
        let cli_rows: Vec<El> = s
            .host
            .cli_versions
            .iter()
            .map(|c| {
                settings_row(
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
                        if c.installed { t.sage } else { t.content_faint },
                    ),
                )
            })
            .collect();
        out = out.child(settings_group(t, Some("CLI Harness Versions & Update Hints"), cli_rows));
    }

    out = out.child(
        row().w_full().justify_end().gap(8.0).child(button(
            t,
            "svc-refresh-all",
            "Refresh All Services",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Re-probe inmem, inagent, inbrowse, and incu over HTTP"),
            |s: &mut WatchmanState| {
                s.refresh_engines();
                s.refresh_http_host();
            },
        )),
    );
    out
}

/// Real `connectors.json` + `vault` manager (0 MCP).
pub fn connectors_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let mut existing_rows = Vec::new();
    for c in &s.host.connectors {
        let cid = c.id.clone();
        existing_rows.push(settings_row(
            t,
            c.label.clone(),
            Some("Saved in connectors.json; secret kept in vault"),
            row()
                .center_y()
                .gap(8.0)
                .child(badge(t, format!("{} · {}", c.kind, c.auth), t.accent))
                .child(button(
                    t,
                    format!("conn-del-{}", c.id),
                    "Remove",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Remove connector"),
                    move |s: &mut WatchmanState| s.remove_connector_item(cid.clone()),
                )),
        ));
    }

    let list_el = if existing_rows.is_empty() {
        form_surface(
            t,
            Some("Configured Connectors"),
            text("No connectors configured yet.")
                .font(typo::small())
                .color(t.content_muted),
        )
    } else {
        settings_group(t, Some("Configured Connectors"), existing_rows)
    };

    let form = form_surface(
        t,
        Some("Add Connector"),
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "conn-kind",
                            &s.host.conn_kind_input,
                            "kind (github, discord, x, email, agent_mail)",
                            None,
                            |s: &mut WatchmanState| &mut s.host.conn_kind_input,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "conn-auth",
                            &s.host.conn_auth_input,
                            "auth (token, api, credentials, server, resend)",
                            None,
                            |s: &mut WatchmanState| &mut s.host.conn_auth_input,
                        )),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "conn-label",
                            &s.host.conn_label_input,
                            "Display label",
                            None,
                            |s: &mut WatchmanState| &mut s.host.conn_label_input,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "conn-secret",
                            &s.host.conn_secret_input,
                            "Secret / API token (optional, saved to vault)",
                            None,
                            |s: &mut WatchmanState| &mut s.host.conn_secret_input,
                        )),
                    ),
            )
            .child(row().w_full().justify_end().child(button(
                t,
                "conn-save",
                "Save Connector",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("Validate and store connector locally"),
                |s: &mut WatchmanState| s.save_connector_form(),
            ))),
    );

    col().w_full().gap(16.0).child(list_el).child(form)
}

/// Live agents (`GET /agents/live`), Orchestrator runs (`GET /orch/runs`), and proposals.
pub fn agents_orch_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let refresh = row().w_full().justify_end().child(button(
        t,
        "orch-refresh",
        "Refresh Live HTTP State",
        ButtonKind::Secondary,
        ButtonSize::Sm,
        Some(&ic::REFRESH),
        None,
        Some("Poll /agents/live, /orch/runs, and /orch/proposals"),
        |s: &mut WatchmanState| s.refresh_http_host(),
    ));

    let live_card = if s.host.live_agents.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No live agents reported by inmem right now.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Live Running Agents"),
            s.host
                .live_agents
                .iter()
                .map(|a| {
                    settings_row(
                        t,
                        if a.name.is_empty() { a.id.clone() } else { a.name.clone() },
                        None,
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, a.harness.clone(), t.accent))
                            .child(badge(t, a.status.clone(), t.sage)),
                    )
                })
                .collect(),
        )
    };

    let runs_card = if s.host.orch_runs.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No Orchestrator runs found for this workspace.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Orchestrator Runs"),
            s.host
                .orch_runs
                .iter()
                .map(|r| {
                    let id_p = r.id.clone();
                    let id_r = r.id.clone();
                    let id_s = r.id.clone();
                    settings_row(
                        t,
                        if r.title.is_empty() { r.id.clone() } else { r.title.clone() },
                        None,
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, r.status.clone(), t.accent))
                            .child(button(
                                t,
                                format!("run-pause-{}", r.id),
                                "Pause",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |s: &mut WatchmanState| {
                                    s.orch_run_control(id_p.clone(), "pause");
                                },
                            ))
                            .child(button(
                                t,
                                format!("run-resume-{}", r.id),
                                "Resume",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |s: &mut WatchmanState| {
                                    s.orch_run_control(id_r.clone(), "resume");
                                },
                            ))
                            .child(button(
                                t,
                                format!("run-stop-{}", r.id),
                                "Stop",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |s: &mut WatchmanState| {
                                    s.orch_run_control(id_s.clone(), "stop");
                                },
                            )),
                    )
                })
                .collect(),
        )
    };

    let props_card = (!s.host.orch_proposals.is_empty()).then(|| {
        settings_group(
            t,
            Some("Pending Proposals"),
            s.host
                .orch_proposals
                .iter()
                .map(|p| {
                    settings_row(
                        t,
                        p.title.clone(),
                        None,
                        badge(t, p.status.clone(), t.skill),
                    )
                })
                .collect(),
        )
    });

    col()
        .w_full()
        .gap(14.0)
        .child(refresh)
        .child(live_card)
        .child(runs_card)
        .children(props_card)
}

/// Real `inmem` Skills & Tasks over HTTP.
pub fn skills_tasks_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let skills_el = if s.host.skills.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No skills returned by inmem GET /memory/skills.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Discovered Skills"),
            s.host
                .skills
                .iter()
                .map(|sk| {
                    settings_row(
                        t,
                        sk.name.clone(),
                        None,
                        badge(t, if sk.path.is_empty() { "skill" } else { "file" }, t.accent),
                    )
                })
                .collect(),
        )
    };

    let tasks_el = if s.host.tasks.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No tasks returned by inmem GET /memory/tasks.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Tracked Tasks"),
            s.host
                .tasks
                .iter()
                .map(|tk| {
                    settings_row(
                        t,
                        if tk.title.is_empty() { tk.id.clone() } else { tk.title.clone() },
                        None,
                        badge(t, tk.status.clone(), t.sage),
                    )
                })
                .collect(),
        )
    };

    col()
        .w_full()
        .gap(14.0)
        .child(row().w_full().justify_end().child(button(
            t,
            "skills-refresh",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Reload skills and tasks from inmem over HTTP"),
            |s: &mut WatchmanState| s.refresh_http_host(),
        )))
        .child(skills_el)
        .child(tasks_el)
}

/// Paired devices store (`runtime-devices.json`, digest-only tokens) & RPC method catalog.
pub fn phones_runtime_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let dev_card = if s.host.paired_devices.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No paired devices yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Paired Devices (Digest-Only)"),
            s.host
                .paired_devices
                .iter()
                .map(|d| {
                    let did = d.id.clone();
                    let access_lbl = if d.access == DeviceAccess::Full {
                        "full"
                    } else {
                        "read"
                    };
                    settings_row(
                        t,
                        d.name.clone(),
                        None,
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(badge(t, access_lbl, t.accent))
                            .child(button(
                                t,
                                format!("dev-revoke-{}", d.id),
                                "Revoke",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |s: &mut WatchmanState| s.revoke_device_item(did.clone()),
                            )),
                    )
                })
                .collect(),
        )
    };

    let form = form_surface(
        t,
        Some("Pair Device"),
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dev-name",
                            &s.host.device_name_input,
                            "Device name",
                            None,
                            |s: &mut WatchmanState| &mut s.host.device_name_input,
                        )),
                    )
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dev-token",
                            &s.host.device_token_input,
                            "Device token (16+ chars; stored as digest only)",
                            None,
                            |s: &mut WatchmanState| &mut s.host.device_token_input,
                        )),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .justify_between()
                    .center_y()
                    .child(segmented_tray(
                        t,
                        vec![
                            segment_button(
                                t,
                                "dev-acc-read",
                                "Read",
                                s.host.device_access == DeviceAccess::Read,
                                |s: &mut WatchmanState, _| s.host.device_access = DeviceAccess::Read,
                            ),
                            segment_button(
                                t,
                                "dev-acc-full",
                                "Full",
                                s.host.device_access == DeviceAccess::Full,
                                |s: &mut WatchmanState, _| s.host.device_access = DeviceAccess::Full,
                            ),
                        ],
                    ))
                    .child(button(
                        t,
                        "dev-add",
                        "Pair",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        None,
                        |s: &mut WatchmanState| s.add_paired_device_form(),
                    )),
            ),
    );

    let rpc_rows: Vec<El> = watchman_engine::rpc_method_catalog()
        .iter()
        .map(|m| {
            settings_row(
                t,
                m.name,
                Some(m.description),
                badge(
                    t,
                    if m.owner_only { "owner" } else { "read" },
                    if m.owner_only { t.skill } else { t.sage },
                ),
            )
        })
        .collect();

    col()
        .w_full()
        .gap(14.0)
        .child(dev_card)
        .child(form)
        .child(settings_group(t, Some("Local RPC Method Catalog"), rpc_rows))
}
