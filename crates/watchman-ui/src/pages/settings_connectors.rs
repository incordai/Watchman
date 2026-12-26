//! Settings › Connectors (`ConnectorsPage.tsx` + `CloudOAuthAndWhatsAppCard.tsx` +
//! `AgentMailCard.tsx` + `ConnectorDialog.tsx` + `ConnectorAssistantPermissions.tsx`):
//! - Deduplicated connector surfaces (zero duplicate GitHub / WhatsApp / Gmail cards)
//! - 3 compact left-aligned icon tabs: `Connectors` · `Mail` · `Permissions`
//! - Centered **Pass / Fail Popup Modal** whenever testing any connection (no scrolling up!).

#![forbid(unsafe_code)]

use rune::{El, Icon, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::CONNECTOR_CATALOG;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, checkbox_row, dropdown,
    form_surface, glass_icon, glass_input, glass_modal, segment_button, segmented_tray,
    settings_group, settings_row, settings_tabs, status_dot, toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{ConnectorTestPopup, ConnectorsTab, WatchmanState};

const CONNECTORS_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "connectors",
        label: "Connectors",
        icon: &ic::PLUG,
        description: Some("One-Click OAuth, Native WhatsApp Multi-Device, and deduplicated connected sources."),
    },
    SettingsTabDef {
        id: "mail",
        label: "Mail",
        icon: &ic::MAIL,
        description: Some("Built-in mail.tm, local Mailpit, and Resend/SMTP mail services for agents."),
    },
    SettingsTabDef {
        id: "perms",
        label: "Permissions",
        icon: &ic::SHIELD,
        description: Some("Watch, Draft, and Auto-reply assistant permissions per channel."),
    },
];

fn connector_icon(kind: &str) -> &'static Icon {
    match kind {
        "database" => &ic::DATABASE,
        "email" | "agent_mail" | "gmail" | "gmail_web" | "resend" => &ic::MAIL,
        "github" => &ic::GITHUB,
        "discord" => &ic::DISCORD,
        "x" => &ic::X_LOGO,
        "linkedin" => &ic::LINKEDIN,
        "youtube" => &ic::YOUTUBE,
        "instagram" => &ic::INSTAGRAM,
        "facebook" => &ic::FACEBOOK,
        "tiktok" => &ic::TIKTOK,
        "reddit" => &ic::REDDIT,
        "whatsapp" => &ic::WHATSAPP,
        "telegram" => &ic::TELEGRAM,
        "calendar" => &ic::CALENDAR,
        _ => &ic::PLUG,
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(settings_tabs(
            t,
            "conn-set",
            &CONNECTORS_TABS,
            s.conn.tab.id(),
            |st: &mut WatchmanState, id| {
                st.conn.tab = ConnectorsTab::from_id(id);
            },
        ))
        .child(
            row()
                .shrink_by(0.0)
                .gap(6.0)
                .child(button(
                    t,
                    "conn-refresh-btn",
                    "Refresh",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH),
                    None,
                    Some("Re-check OAuth, Native WhatsApp, permissions, and connectors.json"),
                    |st: &mut WatchmanState| st.refresh_connectors_page(),
                ))
                .child(button(
                    t,
                    "conn-open-add-btn",
                    "Add connector",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    Some("Add a database, mailbox, Discord, X, Reddit, or social source"),
                    |st: &mut WatchmanState| st.open_add_connector_dialog(),
                )),
        );

    let body = match s.conn.tab {
        ConnectorsTab::Connectors => connectors_main_tab(s, t, kit),
        ConnectorsTab::Mail => agent_mail_tab(s, t),
        ConnectorsTab::Permissions => permissions_tab(s, t),
    };

    // 1. Centered Pass / Fail Test Connection Popup Modal (no scrolling up needed!)
    if let Some(ref popup) = s.conn.test_popup {
        overlays.push(test_result_modal(t, popup));
    }

    // 2. 2-Step Add Connector Modal (`ConnectorDialog.tsx` 1:1 port with Cookie/API dual mode)
    if s.conn.add_open {
        let mut modal_popovers = Vec::new();
        let modal = add_connector_modal(s, t, kit, &mut modal_popovers);
        overlays.push(modal);
        overlays.extend(modal_popovers);
    }

    // 3. Remove Connector Confirmation Modal
    if let Some((cid, clabel)) = s.conn.confirm_remove.clone() {
        let id_ok = cid.clone();
        overlays.push(glass_modal(
            "conn-remove-confirm-modal",
            t,
            format!("Remove \"{clabel}\"?"),
            Some("Agents using this connector will stop, and its local Vault secret will be removed."),
            430.0,
            text("Anything already stored in your memory graph stays intact.")
                .font(typo::body())
                .color(t.content_secondary)
                .wrap(),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "conn-remove-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.conn.confirm_remove = None,
                    ))
                    .child(button(
                        t,
                        "conn-remove-ok",
                        "Remove",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        Some(&ic::TRASH2),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.confirm_remove_connector_action(id_ok.clone());
                        },
                    )),
            ),
            |st: &mut WatchmanState| st.conn.confirm_remove = None,
        ));
    }

    col()
        .key("page-settings-connectors")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

fn connectors_main_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    // A. One-Click OAuth (Google Gmail, Google Calendar, GitHub) — single canonical home, zero duplicates
    let oauth_specs: [(&'static str, &'static str, &'static str); 3] = [
        (
            "gmail",
            "Gmail (OAuth 2.0 + PKCE)",
            "Sign in with Google via Incord Cloud & local /callback — no app password needed.",
        ),
        (
            "calendar",
            "Google Calendar (OAuth 2.0)",
            "Sync free/busy slots and upcoming meetings across desktop and Cloud.",
        ),
        (
            "github",
            "GitHub (OAuth 2.0)",
            "Connect GitHub once via OAuth 2.0 + local /callback for issues, PRs, and repo activity.",
        ),
    ];

    let oauth_rows: Vec<El> = oauth_specs
        .into_iter()
        .map(|(pid, label, desc)| {
            let st = s.conn.oauth_statuses.iter().find(|o| o.provider == pid);
            let connected = st.is_some_and(|o| o.connected);
            let acc_lbl = st.and_then(|o| o.account_label.as_deref());
            let sub = if connected {
                match acc_lbl {
                    Some(a) => format!("Connected as {}", s.maybe_mask(a)),
                    None => "Connected via OAuth 2.0".into(),
                }
            } else {
                desc.to_string()
            };
            let is_authorizing = s.conn.oauth_busy_provider.as_deref() == Some(pid);
            let color = if connected { t.sage } else { t.content_faint };
            el().key(format!("conn-oauth-row-{pid}")).w_full().child(settings_row(
                t,
                label,
                Some(sub.as_str()),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, connector_icon(pid), 14.0, color))
                    .child(button(
                        t,
                        format!("conn-oauth-test-{pid}"),
                        "Test",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Test connection and show Pass/Fail popup"),
                        move |st: &mut WatchmanState| st.test_oauth_provider_action(pid),
                    ))
                    .child(button(
                        t,
                        format!("conn-oauth-connect-{pid}"),
                        if is_authorizing {
                            "Authorizing…"
                        } else if connected {
                            "Reconnect"
                        } else {
                            "Connect"
                        },
                        if connected { ButtonKind::Secondary } else { ButtonKind::Primary },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.open_oauth_connect_action(pid),
                    ))
                    .children(connected.then(|| {
                        button(
                            t,
                            format!("conn-oauth-disc-{pid}"),
                            "Disconnect",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| st.disconnect_oauth_action(pid),
                        )
                    })),
            ))
        })
        .collect();

    let oauth_group = settings_group(t, Some("One-Click OAuth (Google & GitHub)"), oauth_rows);

    // B. Native WhatsApp Multi-Device (`whatsapp-rust` via `inagent :9186`) — single canonical WhatsApp
    let wa = s.conn.whatsapp.as_ref();
    let wa_connected = wa.is_some_and(|w| w.connected);
    let wa_running = wa.is_some_and(|w| w.running);
    let wa_desc = match wa {
        None => "Waiting for local Inagent service (:9186).".to_string(),
        Some(w) if w.connected => {
            let jid = w
                .jid
                .as_deref()
                .map(|j| j.split('@').next().unwrap_or(j))
                .unwrap_or("linked");
            format!(
                "Connected ({}) · {} contacts · {} recent messages",
                s.maybe_mask(jid),
                w.contacts_count,
                w.recent_messages_count
            )
        }
        Some(w) if w.running => "Waiting for QR scan or 8-digit phone pairing code…".to_string(),
        Some(_) => "Not linked yet. Link once with QR code or your phone number (zero Chromium window).".to_string(),
    };
    let wa_color = if wa_connected { t.sage } else { t.content_faint };

    let mut wa_col = col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(settings_row(
            t,
            "WhatsApp Multi-Device",
            Some(wa_desc.as_str()),
            row()
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, &ic::WHATSAPP, 14.0, wa_color))
                .child(button(
                    t,
                    "conn-wa-test-btn",
                    "Test",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Check native WhatsApp session status in popup"),
                    |st: &mut WatchmanState| st.test_whatsapp_action(),
                ))
                .children((!wa_connected).then(|| {
                    button(
                        t,
                        "conn-wa-qr-btn",
                        if s.conn.wa_busy {
                            "Starting…"
                        } else if wa_running {
                            "Refresh QR"
                        } else {
                            "Link with QR"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.start_whatsapp_qr_action(),
                    )
                }))
                .children((wa_running || wa.is_some_and(|w| w.paired)).then(|| {
                    button(
                        t,
                        "conn-wa-unlink-btn",
                        "Unlink",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.disconnect_whatsapp_action(true),
                    )
                })),
        ));

    if !wa_connected {
        let qr_str = wa.and_then(|w| w.qr_code.as_deref()).filter(|q| !q.trim().is_empty());
        let qr_block = qr_str.map(|qr| {
            col()
                .key("conn-wa-qr-panel")
                .shrink_by(0.0)
                .items_center()
                .gap(6.0)
                .child(crate::pages::settings_phones::qr_matrix_canvas_sized(
                    "conn-wa-qr-canvas",
                    qr,
                    184.0,
                    t,
                ))
                .child(
                    text("WhatsApp › Settings › Linked Devices › Link a Device")
                        .font(typo::badge())
                        .color(t.content_muted),
                )
        });
        let qr_waiting = (wa_running && qr_str.is_none()).then(|| {
            text("Generating WhatsApp QR code from Inagent… (auto-refreshing every 2.5s)")
                .font(typo::small())
                .color(t.content_muted)
        });
        let pair_code_badge = s
            .conn
            .wa_pair_code
            .as_deref()
            .or_else(|| wa.and_then(|w| w.pairing_code.as_deref()))
            .map(|code| {
                let clean: String = code
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .map(|c| c.to_ascii_uppercase())
                    .collect();
                let formatted = if clean.len() == 8 {
                    format!("{}-{}", &clean[..4], &clean[4..])
                } else {
                    code.to_string()
                };
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, format!("Pairing code: {formatted}"), t.sage))
                    .child(
                        text("Open WhatsApp › Linked Devices › Link with phone number instead")
                            .font(typo::small())
                            .color(t.content_muted),
                    )
            });
        let wa_err = wa
            .and_then(|w| w.last_error.as_deref())
            .filter(|e| !e.trim().is_empty())
            .map(|err| {
                text(err.to_string())
                    .font(typo::small())
                    .color(t.danger)
                    .wrap()
            });

        let phone_panel = col()
            .grow(1.0)
            .min_w(240.0)
            .gap(8.0)
            .children(qr_waiting)
            .child(
                text("Or pair with phone number")
                    .font(typo::small())
                    .color(t.content_secondary),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(
                        el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "conn-wa-phone-in",
                            &s.conn.wa_phone_in,
                            "Country code + digits (e.g. 919876543210)",
                            Some(&ic::WHATSAPP),
                            |st: &mut WatchmanState| &mut st.conn.wa_phone_in,
                        )),
                    )
                    .child(button(
                        t,
                        "conn-wa-pair-btn",
                        "Get Pairing Code",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.request_whatsapp_pair_code_action(),
                    )),
            )
            .children(pair_code_badge)
            .children(wa_err);

        wa_col = wa_col.child(
            wrap_row(14.0)
                .w_full()
                .children(qr_block)
                .child(phone_panel),
        );
    }

    let wa_card = form_surface(t, Some("Native WhatsApp (Multi-Device Rust Client)"), wa_col);

    // C. Deduplicated Configured Connectors (`connectors.json`)
    let conn_rows: Vec<El> = s
        .host
        .connectors
        .iter()
        .map(|c| {
            let cid_test = c.id.clone();
            let cid_rem = c.id.clone();
            let clbl_rem = c.label.clone();
            let is_cookie = c.auth == "login-window" && watchman_engine::is_social_cookie_site(&c.kind);
            let cookie_prof = c
                .settings
                .get("profile")
                .and_then(|v| v.as_str())
                .unwrap_or("default")
                .to_string();
            let cookie_count = if is_cookie {
                watchman_engine::saved_social_cookie_count(&c.kind, &cookie_prof)
            } else {
                0
            };
            let kind_login = c.kind.clone();
            let prof_login = cookie_prof.clone();
            let sub = if is_cookie {
                if cookie_count > 0 {
                    format!("Cookie session · {cookie_count} cookie(s) saved in Vault")
                } else {
                    "Cookie login window · click \"Open log-in\" to sign in".into()
                }
            } else {
                format!("{} · {} · secret stored in local Vault", c.kind, c.auth)
            };
            el().key(format!("conn-row-{}", c.id)).w_full().child(settings_row(
                t,
                c.label.clone(),
                Some(sub.as_str()),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, connector_icon(&c.kind), 14.0, t.accent))
                    .child(badge(
                        t,
                        if is_cookie && cookie_count == 0 {
                            "Sign in needed"
                        } else if c.enabled {
                            "Connected"
                        } else {
                            "Disabled"
                        },
                        if is_cookie && cookie_count == 0 {
                            t.skill
                        } else if c.enabled {
                            t.sage
                        } else {
                            t.content_faint
                        },
                    ))
                    .children(is_cookie.then(|| {
                        button(
                            t,
                            format!("conn-login-{}", c.id),
                            if cookie_count > 0 { "Open log-in" } else { "Log in" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::GLOBE),
                            None,
                            Some("Open login browser to refresh saved cookies"),
                            move |st: &mut WatchmanState| {
                                st.open_social_cookie_login_action(
                                    kind_login.clone(),
                                    prof_login.clone(),
                                );
                            },
                        )
                    }))
                    .child(button(
                        t,
                        format!("conn-test-{}", c.id),
                        "Test",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Test connection and show Pass/Fail popup"),
                        move |st: &mut WatchmanState| st.test_connector_by_id_action(cid_test.clone()),
                    ))
                    .child(button(
                        t,
                        format!("conn-del-{}", c.id),
                        "Remove",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        Some(&ic::TRASH2),
                        None,
                        Some("Remove connector"),
                        move |st: &mut WatchmanState| {
                            st.conn.confirm_remove = Some((cid_rem.clone(), clbl_rem.clone()));
                        },
                    )),
            ))
        })
        .collect();

    let saved_list = if conn_rows.is_empty() {
        form_surface(
            t,
            Some("Connected Sources (connectors.json)"),
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    text("No extra connectors added yet. Click \"Add connector\" to add a Database, IMAP Email, Discord, X, Reddit, or social source.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
        )
    } else {
        settings_group(t, Some("Connected Sources (connectors.json)"), conn_rows)
    };

    col()
        .key("conn-tab-body-connectors")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(oauth_group)
        .child(wa_card)
        .child(saved_list)
}

fn agent_mail_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let chosen_is_mailtm = s.conn.chosen_mail_service.is_empty();
    let mut rows = vec![
        el().key("conn-mail-mailtm").w_full().child(settings_row(
            t,
            "mail.tm",
            Some("Free internet test inboxes, zero setup. Never send secrets here."),
            row()
                .center_y()
                .gap(6.0)
                .child(if chosen_is_mailtm {
                    badge(t, "Agents use this", t.sage)
                } else {
                    button(
                        t,
                        "conn-mail-use-mailtm",
                        "Use for agents",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.conn.chosen_mail_service.clear(),
                    )
                })
                .child(button(
                    t,
                    "conn-mail-test-mailtm",
                    "Test",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Test live mail.tm domain availability"),
                    |st: &mut WatchmanState| st.test_builtin_mail_action("mailtm"),
                )),
        )),
        el().key("conn-mail-local").w_full().child(settings_row(
            t,
            "This machine (Local Mailpit)",
            Some("Local mail server on this computer for testing your own apps. Nothing leaves your machine."),
            row().center_y().gap(6.0).child(button(
                t,
                "conn-mail-test-local",
                "Test",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                Some("Probe local Mailpit HTTP server"),
                |st: &mut WatchmanState| st.test_builtin_mail_action("local"),
            )),
        )),
    ];

    for c in s.host.connectors.iter().filter(|c| c.kind == "agent_mail") {
        let cid_use = c.id.clone();
        let cid_test = c.id.clone();
        let is_chosen = s.conn.chosen_mail_service == c.id;
        rows.push(el().key(format!("conn-mail-custom-{}", c.id)).w_full().child(settings_row(
            t,
            c.label.clone(),
            Some(if c.auth == "resend" {
                "Resend domain mail service (API key stored in Vault)"
            } else {
                "Custom SMTP / IMAP agent mail server"
            }),
            row()
                .center_y()
                .gap(6.0)
                .child(if is_chosen {
                    badge(t, "Agents use this", t.sage)
                } else {
                    button(
                        t,
                        format!("conn-mail-use-{}", c.id),
                        "Use for agents",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.conn.chosen_mail_service = cid_use.clone(),
                    )
                })
                .child(button(
                    t,
                    format!("conn-mail-test-{}", c.id),
                    "Test",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.test_connector_by_id_action(cid_test.clone()),
                )),
        )));
    }

    col()
        .key("conn-tab-body-mail")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(settings_group(t, Some("Email for Agents"), rows))
}

fn permissions_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let rows: Vec<El> = s
        .conn
        .permissions
        .iter()
        .map(|row_p| {
            let id_w = row_p.connector.clone();
            let id_d = row_p.connector.clone();
            let id_r = row_p.connector.clone();

            let reply_ctrl = if row_p.reply_locked {
                badge(t, "Locked (Draft only)", t.skill)
            } else {
                row()
                    .center_y()
                    .gap(4.0)
                    .child(text("Reply").font(typo::small()).color(t.content_muted))
                    .child(toggle(
                        t,
                        format!("conn-perm-reply-{}", row_p.connector),
                        format!("{} auto-reply", row_p.label),
                        row_p.reply,
                        move |st: &mut WatchmanState, _| {
                            st.toggle_connector_perm_action(id_r.clone(), "reply");
                        },
                    ))
            };

            el().key(format!("conn-perm-row-{}", row_p.connector))
                .w_full()
                .child(settings_row(
                    t,
                    row_p.label.clone(),
                    Some(row_p.hint.as_str()),
                    row()
                        .center_y()
                        .gap(10.0)
                        .child(glass_icon(
                            t,
                            connector_icon(&row_p.connector),
                            14.0,
                            t.content_secondary,
                        ))
                        .child(
                            row()
                                .center_y()
                                .gap(4.0)
                                .child(text("Watch").font(typo::small()).color(t.content_muted))
                                .child(toggle(
                                    t,
                                    format!("conn-perm-watch-{}", row_p.connector),
                                    format!("{} watch", row_p.label),
                                    row_p.watch,
                                    move |st: &mut WatchmanState, _| {
                                        st.toggle_connector_perm_action(id_w.clone(), "watch");
                                    },
                                )),
                        )
                        .child(
                            row()
                                .center_y()
                                .gap(4.0)
                                .child(text("Draft").font(typo::small()).color(t.content_muted))
                                .child(toggle(
                                    t,
                                    format!("conn-perm-draft-{}", row_p.connector),
                                    format!("{} draft", row_p.label),
                                    row_p.draft,
                                    move |st: &mut WatchmanState, _| {
                                        st.toggle_connector_perm_action(id_d.clone(), "draft");
                                    },
                                )),
                        )
                        .child(reply_ctrl),
                ))
        })
        .collect();

    col()
        .key("conn-tab-body-perms")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(settings_group(
            t,
            Some("Assistant Connector Permissions (Inagent)"),
            rows,
        ))
}

/// Centered Pass / Fail Popup Modal shown whenever ANY connector test is triggered.
fn test_result_modal(t: &WatchmanTheme, popup: &ConnectorTestPopup) -> El {
    match popup {
        ConnectorTestPopup::Testing { title, .. } => glass_modal(
            "conn-test-result-modal",
            t,
            format!("Testing {title}"),
            Some("Running live connection check…"),
            440.0,
            row()
                .key("conn-test-modal-testing")
                .w_full()
                .center_y()
                .gap(10.0)
                .py(8.0)
                .child(status_dot(t.accent, 8.0, None))
                .child(
                    text("Contacting service and verifying saved credentials…")
                        .font(typo::body())
                        .color(t.content_secondary)
                        .wrap(),
                ),
            Some(row().w_full().justify_end().child(button(
                t,
                "conn-test-modal-close",
                "Close",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.conn.test_popup = None,
            ))),
            |st: &mut WatchmanState| st.conn.test_popup = None,
        ),
        ConnectorTestPopup::Done(res) => {
            let status_color = if res.ok { t.sage } else { t.danger };
            let status_icon = if res.ok {
                &ic::CHECK_CIRCLE
            } else {
                &ic::ALERT_TRIANGLE
            };
            let status_word = if res.ok { "Connection Passed" } else { "Connection Failed" };
            let badge_word = if res.ok { "PASS" } else { "FAIL" };

            let body = col()
                .key(if res.ok { "conn-test-modal-pass" } else { "conn-test-modal-fail" })
                .w_full()
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(10.0)
                        .padding(12.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(status_color.alpha(0.12))
                        .border(t.hair, status_color.alpha(0.45))
                        .child(glass_icon(t, status_icon, 20.0, status_color))
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    row()
                                        .center_y()
                                        .gap(8.0)
                                        .child(badge(t, badge_word, status_color))
                                        .child(
                                            text(res.summary.clone())
                                                .font(typo::label())
                                                .color(t.content)
                                                .wrap(),
                                        ),
                                )
                                .child(
                                    text(res.detail.clone())
                                        .font(typo::small())
                                        .color(t.content_secondary)
                                        .wrap(),
                                ),
                        ),
                );

            glass_modal(
                "conn-test-result-modal",
                t,
                format!("{} — {}", res.title, status_word),
                Some("Live connection test result"),
                460.0,
                body,
                Some(
                    row()
                        .w_full()
                        .justify_end()
                        .gap(8.0)
                        .child(button(
                            t,
                            "conn-test-modal-retry",
                            "Test again",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::REFRESH),
                            None,
                            None,
                            |st: &mut WatchmanState| st.retry_connector_test_popup(),
                        ))
                        .child(button(
                            t,
                            "conn-test-modal-close",
                            "Close",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.conn.test_popup = None,
                        )),
                ),
                |st: &mut WatchmanState| st.conn.test_popup = None,
            )
        }
    }
}

/// 2-Step Add Connector Modal (`ConnectorDialog.tsx` 1:1 port — zero duplicate entries,
/// full Database/Email/AgentMail/GitHub/Discord forms + 2-mode Cookie/API Key Social login
/// with Watchman Browser & system Chrome/Brave/Edge/Chromium selector).
fn add_connector_modal(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let selected_spec = s
        .conn
        .add_kind
        .as_deref()
        .and_then(watchman_engine::connector_kind_spec);

    let (title, subtitle, body, footer) = if let Some(spec) = selected_spec {
        let mut fields = col()
            .key("conn-add-step2")
            .w_full()
            .min_w(0.0)
            .gap(10.0)
            .child(
                col()
                    .w_full()
                    .gap(4.0)
                    .child(text("Display label").font(typo::small()).color(t.content_muted))
                    .child(glass_input(
                        t,
                        kit,
                        "conn-add-label-in",
                        &s.conn.add_label_in,
                        "Display name",
                        Some(connector_icon(spec.id)),
                        |st: &mut WatchmanState| &mut st.conn.add_label_in,
                    )),
            );

        fields = match spec.id {
            "database" => fields.child(database_dialog_fields(s, t, kit)),
            "email" => fields.child(email_dialog_fields(s, t, kit)),
            "agent_mail" => fields.child(agent_mail_dialog_fields(s, t, kit)),
            "github" => fields.child(github_dialog_fields(s, t, kit)),
            "discord" => fields.child(discord_dialog_fields(s, t, kit)),
            other if watchman_engine::is_social_cookie_site(other) => {
                fields.child(social_dialog_fields(s, t, kit, overlays, spec.id, spec.label))
            }
            _ => fields,
        };

        let foot = row()
            .w_full()
            .justify_between()
            .gap(8.0)
            .child(button(
                t,
                "conn-add-back-btn",
                "Back",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.conn.add_kind = None;
                    st.conn.login_browser_dd_open = false;
                },
            ))
            .child(button(
                t,
                "conn-add-save-btn",
                "Connect",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::CHECK),
                None,
                None,
                |st: &mut WatchmanState| st.save_add_connector_dialog(),
            ));

        (
            format!("Connect {}", spec.label),
            Some(spec.description),
            fields,
            Some(foot),
        )
    } else {
        let mut grid = wrap_row(8.0).key("conn-add-kind-grid");
        for spec in CONNECTOR_CATALOG {
            let kid = spec.id.to_string();
            grid = grid.child(
                el().key(format!("conn-pick-{}", spec.id))
                    .role("button")
                    .label(spec.label)
                    .w(240.0)
                    .padding(10.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.selection_subtle)
                    .hover(t.selection_strong)
                    .border(t.hair, t.stroke)
                    .on_press(move |st: &mut WatchmanState| st.pick_add_connector_kind(kid.clone()))
                    .child(
                        row()
                            .w_full()
                            .gap(8.0)
                            .child(glass_icon(t, connector_icon(spec.id), 15.0, t.accent))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(2.0)
                                    .child(text(spec.label).font(typo::label()).color(t.content))
                                    .child(
                                        text(spec.description)
                                            .font(typo::small())
                                            .color(t.content_muted)
                                            .wrap(),
                                    ),
                            ),
                    ),
            );
        }

        let scroll_grid = col()
            .w_full()
            .h(340.0)
            .scroll(rune::ScrollSpec::default())
            .child(grid);

        (
            "Add a connector".to_string(),
            Some("Sign in once here; secrets and cookies stay encrypted in your local Vault."),
            scroll_grid,
            Some(row().w_full().justify_end().child(button(
                t,
                "conn-add-cancel-btn",
                "Cancel",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.conn.add_open = false,
            ))),
        )
    };

    glass_modal(
        "conn-add-modal",
        t,
        title,
        subtitle,
        560.0,
        body,
        footer,
        |st: &mut WatchmanState| {
            st.conn.add_open = false;
            st.conn.add_kind = None;
            st.conn.login_browser_dd_open = false;
        },
    )
}

fn database_dialog_fields(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let db_btns = [("sqlite", "SQLite"), ("postgres", "Postgres"), ("mysql", "MySQL")]
        .into_iter()
        .map(|(id, lbl)| {
            segment_button(
                t,
                format!("conn-db-type-{id}"),
                lbl,
                s.conn.db_type == id,
                move |st: &mut WatchmanState, _| st.conn.db_type = id.into(),
            )
        })
        .collect();

    let mut out = col()
        .w_full()
        .gap(8.0)
        .child(segmented_tray(t, db_btns));

    if s.conn.db_type == "sqlite" {
        out = out.child(glass_input(
            t,
            kit,
            "conn-add-host-in",
            &s.conn.add_host_in,
            "Path to SQLite .db file (e.g. C:\\data\\app.db)",
            Some(&ic::DATABASE),
            |st: &mut WatchmanState| &mut st.conn.add_host_in,
        ));
    } else {
        out = out
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-host-in",
                        &s.conn.add_host_in,
                        "Host (e.g. db.example.com)",
                        Some(&ic::GLOBE),
                        |st: &mut WatchmanState| &mut st.conn.add_host_in,
                    )))
                    .child(el().w(90.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-port-in",
                        &s.conn.add_port_in,
                        if s.conn.db_type == "mysql" { "3306" } else { "5432" },
                        None,
                        |st: &mut WatchmanState| &mut st.conn.add_port_in,
                    ))),
            )
            .child(glass_input(
                t,
                kit,
                "conn-add-dbname-in",
                &s.conn.add_db_name_in,
                "Database name",
                Some(&ic::DATABASE),
                |st: &mut WatchmanState| &mut st.conn.add_db_name_in,
            ))
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-user-in",
                        &s.conn.add_user_in,
                        "Username",
                        Some(&ic::USER),
                        |st: &mut WatchmanState| &mut st.conn.add_user_in,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-secret-in",
                        &s.conn.add_secret_in,
                        "Password (stored in Vault)",
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.conn.add_secret_in,
                    ))),
            );
    }

    out.child(
        row()
            .w_full()
            .gap(8.0)
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "conn-add-extra1-in",
                &s.conn.add_extra1_in,
                "Table (optional — blank = all tables)",
                None,
                |st: &mut WatchmanState| &mut st.conn.add_extra1_in,
            )))
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "conn-add-extra2-in",
                &s.conn.add_extra2_in,
                "Or SELECT query (optional)",
                None,
                |st: &mut WatchmanState| &mut st.conn.add_extra2_in,
            ))),
    )
}

fn email_dialog_fields(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let prov_btns = [
        ("gmail", "Gmail"),
        ("icloud", "iCloud"),
        ("yahoo", "Yahoo"),
        ("other", "Other IMAP"),
    ]
    .into_iter()
    .map(|(id, lbl)| {
        segment_button(
            t,
            format!("conn-email-prov-{id}"),
            lbl,
            s.conn.email_provider == id,
            move |st: &mut WatchmanState, _| st.conn.email_provider = id.into(),
        )
    })
    .collect();

    let mut out = col()
        .w_full()
        .gap(8.0)
        .child(segmented_tray(t, prov_btns))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-user-in",
                    &s.conn.add_user_in,
                    "Email address (you@example.com)",
                    Some(&ic::MAIL),
                    |st: &mut WatchmanState| &mut st.conn.add_user_in,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-secret-in",
                    &s.conn.add_secret_in,
                    "App-specific password (Vault)",
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.conn.add_secret_in,
                ))),
        );

    if s.conn.email_provider == "other" {
        out = out.child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-host-in",
                    &s.conn.add_host_in,
                    "IMAP server (imap.example.com)",
                    Some(&ic::GLOBE),
                    |st: &mut WatchmanState| &mut st.conn.add_host_in,
                )))
                .child(el().w(90.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-port-in",
                    &s.conn.add_port_in,
                    "993",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_port_in,
                ))),
        );
    }

    out.child(glass_input(
        t,
        kit,
        "conn-add-extra1-in",
        &s.conn.add_extra1_in,
        "Folder (optional — INBOX by default)",
        None,
        |st: &mut WatchmanState| &mut st.conn.add_extra1_in,
    ))
    .child(
        text("Tip: For Gmail, One-Click Google OAuth above requires no app password.")
            .font(typo::small())
            .color(t.content_faint)
            .wrap(),
    )
}

fn agent_mail_dialog_fields(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let way_btns = [
        ("resend", "Resend (API Key)"),
        ("server", "My mail server (SMTP + IMAP)"),
    ]
    .into_iter()
    .map(|(id, lbl)| {
        segment_button(
            t,
            format!("conn-amail-way-{id}"),
            lbl,
            s.conn.agent_mail_way == id,
            move |st: &mut WatchmanState, _| st.conn.agent_mail_way = id.into(),
        )
    })
    .collect();

    let mut out = col().w_full().gap(8.0).child(segmented_tray(t, way_btns));
    if s.conn.agent_mail_way == "resend" {
        out = out
            .child(glass_input(
                t,
                kit,
                "conn-add-secret-in",
                &s.conn.add_secret_in,
                "Resend full-access API key (re_…)",
                Some(&ic::KEY),
                |st: &mut WatchmanState| &mut st.conn.add_secret_in,
            ))
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-host-in",
                        &s.conn.add_host_in,
                        "Receiving domain (e.g. abc123.resend.app)",
                        Some(&ic::GLOBE),
                        |st: &mut WatchmanState| &mut st.conn.add_host_in,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-user-in",
                        &s.conn.add_user_in,
                        "Resend account email (optional)",
                        Some(&ic::MAIL),
                        |st: &mut WatchmanState| &mut st.conn.add_user_in,
                    ))),
            );
    } else {
        out = out
            .child(glass_input(
                t,
                kit,
                "conn-add-dbname-in",
                &s.conn.add_db_name_in,
                "Mailbox address (you@example.com)",
                Some(&ic::MAIL),
                |st: &mut WatchmanState| &mut st.conn.add_db_name_in,
            ))
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-host-in",
                        &s.conn.add_host_in,
                        "SMTP server (smtp.example.com)",
                        Some(&ic::GLOBE),
                        |st: &mut WatchmanState| &mut st.conn.add_host_in,
                    )))
                    .child(el().w(84.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-port-in",
                        &s.conn.add_port_in,
                        "465",
                        None,
                        |st: &mut WatchmanState| &mut st.conn.add_port_in,
                    ))),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-user-in",
                        &s.conn.add_user_in,
                        "SMTP user",
                        Some(&ic::USER),
                        |st: &mut WatchmanState| &mut st.conn.add_user_in,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-secret-in",
                        &s.conn.add_secret_in,
                        "SMTP password (Vault)",
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.conn.add_secret_in,
                    ))),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-extra1-in",
                        &s.conn.add_extra1_in,
                        "IMAP server (imap.example.com)",
                        Some(&ic::GLOBE),
                        |st: &mut WatchmanState| &mut st.conn.add_extra1_in,
                    )))
                    .child(el().w(84.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-extra2-in",
                        &s.conn.add_extra2_in,
                        "993",
                        None,
                        |st: &mut WatchmanState| &mut st.conn.add_extra2_in,
                    ))),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-extra3-in",
                        &s.conn.add_extra3_in,
                        "IMAP user (optional if same)",
                        Some(&ic::USER),
                        |st: &mut WatchmanState| &mut st.conn.add_extra3_in,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "conn-add-secret2-in",
                        &s.conn.add_secret2_in,
                        "IMAP password (blank = same)",
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.conn.add_secret2_in,
                    ))),
            );
    }
    out
}

fn github_dialog_fields(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .w_full()
        .gap(8.0)
        .child(glass_input(
            t,
            kit,
            "conn-add-secret-in",
            &s.conn.add_secret_in,
            "Personal access token (github_pat_… or ghp_…)",
            Some(&ic::KEY),
            |st: &mut WatchmanState| &mut st.conn.add_secret_in,
        ))
        .child(glass_input(
            t,
            kit,
            "conn-add-extra1-in",
            &s.conn.add_extra1_in,
            "Repositories (optional, owner/name comma-separated; blank = all)",
            Some(&ic::GIT_BRANCH),
            |st: &mut WatchmanState| &mut st.conn.add_extra1_in,
        ))
        .child(
            text("Alternative to One-Click GitHub OAuth above. Token is stored write-only in Vault.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        )
}

fn discord_dialog_fields(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .w_full()
        .gap(8.0)
        .child(glass_input(
            t,
            kit,
            "conn-add-secret-in",
            &s.conn.add_secret_in,
            "Discord Bot Token (Developer Portal › Bot › Token)",
            Some(&ic::LOCK),
            |st: &mut WatchmanState| &mut st.conn.add_secret_in,
        ))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-host-in",
                    &s.conn.add_host_in,
                    "Server (Guild) ID",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_host_in,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-extra1-in",
                    &s.conn.add_extra1_in,
                    "Channels to watch (optional)",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_extra1_in,
                ))),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-extra2-in",
                    &s.conn.add_extra2_in,
                    "Releases channel ID (optional)",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_extra2_in,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-extra3-in",
                    &s.conn.add_extra3_in,
                    "Welcome channel ID (optional)",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_extra3_in,
                ))),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-dbname-in",
                    &s.conn.add_db_name_in,
                    "GitHub repos to announce (owner/name)",
                    Some(&ic::GIT_BRANCH),
                    |st: &mut WatchmanState| &mut st.conn.add_db_name_in,
                )))
                .child(el().w(140.0).child(glass_input(
                    t,
                    kit,
                    "conn-add-extra4-in",
                    &s.conn.add_extra4_in,
                    "TTS voice (af_heart)",
                    None,
                    |st: &mut WatchmanState| &mut st.conn.add_extra4_in,
                ))),
        )
        .child(glass_input(
            t,
            kit,
            "conn-add-user-in",
            &s.conn.add_user_in,
            "Website Voice Guide index.json URL (optional)",
            Some(&ic::LINK2),
            |st: &mut WatchmanState| &mut st.conn.add_user_in,
        ))
        .child(checkbox_row(
            t,
            "conn-discord-voice-cb",
            "Create & send native Discord voice notes using local TTS",
            s.conn.add_voice_replies,
            |st: &mut WatchmanState| st.conn.add_voice_replies = !st.conn.add_voice_replies,
        ))
}

/// 2-Mode Social Connector form:
/// - **Option 1: My account (Cookie / Login Window)** with Login Browser dropdown (`Auto`,
///   `Watchman Browser`, detected Chrome / Brave / Edge / Chromium), `Open <Site> log-in`,
///   and `I've logged in` auto-cookie capture straight into Vault!
/// - **Option 2: Official API (API Key)** for X (`X_BEARER_TOKEN`) and Reddit (`REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET`).
fn social_dialog_fields(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    site_id: &'static str,
    site_label: &'static str,
) -> El {
    let supports_api = matches!(site_id, "x" | "reddit");
    let mut out = col().w_full().min_w(0.0).gap(10.0);

    if supports_api {
        let way_btns = vec![
            segment_button(
                t,
                "conn-social-way-cookie",
                "My account (Cookie)",
                s.conn.social_way != "api",
                |st: &mut WatchmanState, _| st.conn.social_way = "cookie".into(),
            ),
            segment_button(
                t,
                "conn-social-way-api",
                "Official API (API Key)",
                s.conn.social_way == "api",
                |st: &mut WatchmanState, _| st.conn.social_way = "api".into(),
            ),
        ];
        out = out.child(segmented_tray(t, way_btns));
    }

    if supports_api && s.conn.social_way == "api" {
        if site_id == "x" {
            out = out
                .child(glass_input(
                    t,
                    kit,
                    "conn-add-secret-in",
                    &s.conn.add_secret_in,
                    "X Bearer Token (AAAA…)",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.conn.add_secret_in,
                ))
                .child(
                    text("developer.x.com › your app › Keys and tokens › Bearer token (app-only). Stored write-only in Vault.")
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                );
        } else {
            out = out
                .child(glass_input(
                    t,
                    kit,
                    "conn-add-secret-in",
                    &s.conn.add_secret_in,
                    "Reddit Client ID (under the app's name)",
                    Some(&ic::KEY),
                    |st: &mut WatchmanState| &mut st.conn.add_secret_in,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "conn-add-secret2-in",
                    &s.conn.add_secret2_in,
                    "Reddit Client Secret",
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.conn.add_secret2_in,
                ))
                .child(
                    text("reddit.com/prefs/apps › create an app of type script. Stored write-only in Vault.")
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                );
        }
    } else {
        // Build Login Browser dropdown options (Auto + Watchman Browser + all installed system browsers)
        let first_ext = s
            .conn
            .login_browsers
            .iter()
            .find(|b| b.id != "builtin" && b.available)
            .map(|b| b.label.as_str())
            .unwrap_or("Watchman Browser");
        let mut browser_opts = vec![
            DropdownOption::simple("auto", format!("Auto ({first_ext})")).with_icon(&ic::GLOBE),
        ];
        for b in &s.conn.login_browsers {
            if b.available {
                browser_opts
                    .push(DropdownOption::simple(b.id.clone(), b.label.clone()).with_icon(&ic::GLOBE));
            }
        }
        let current_browser_lbl = browser_opts
            .iter()
            .find(|o| o.id == s.conn.login_browser_pref)
            .map(|o| o.label.clone())
            .unwrap_or_else(|| format!("Auto ({first_ext})"));

        let site_s = site_id.to_string();
        let prof_s = s.conn.social_profile.clone();

        out = out.child(
            text(format!(
                "Opens an isolated profile for {site_label} using Watchman Browser or a browser installed on your system. Session cookies are automatically extracted and saved in your encrypted Vault like API keys."
            ))
            .font(typo::small())
            .color(t.content_muted)
            .wrap(),
        );

        if s.conn.social_signed_in {
            out = out.child(
                row()
                    .key("conn-social-signed-in-ok")
                    .w_full()
                    .padding(10.0)
                    .center_y()
                    .gap(8.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.sage.alpha(0.12))
                    .border(t.hair, t.sage.alpha(0.45))
                    .child(glass_icon(t, &ic::CHECK_CIRCLE, 16.0, t.sage))
                    .child(
                        text(format!("Logged in to {site_label} — session cookies saved in Vault"))
                            .font(typo::label())
                            .color(t.sage),
                    ),
            );
        } else {
            out = out
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(text("Login browser").font(typo::small()).color(t.content_muted))
                        .child(el().grow(1.0).min_w(0.0).child(dropdown(
                            "conn-login-browser",
                            t,
                            kit,
                            overlays,
                            s.conn.login_browser_dd_open,
                            Placement::BottomStart,
                            290.0,
                            Some("Choose login browser"),
                            current_browser_lbl,
                            Some(&ic::GLOBE),
                            true,
                            Some("Use Watchman Browser or an installed Chromium browser"),
                            &browser_opts,
                            &s.conn.login_browser_pref,
                            None,
                            |st: &mut WatchmanState| {
                                st.conn.login_browser_dd_open = !st.conn.login_browser_dd_open;
                            },
                            |st: &mut WatchmanState| st.conn.login_browser_dd_open = false,
                            |st: &mut WatchmanState, id| {
                                st.conn.login_browser_pref = id;
                                st.conn.login_browser_dd_open = false;
                            },
                        ))),
                )
                .child(
                    wrap_row(8.0)
                        .child(button(
                            t,
                            "conn-social-open-login-btn",
                            format!("Open {site_label} log-in"),
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::GLOBE),
                            None,
                            Some("Open isolated login window"),
                            move |st: &mut WatchmanState| {
                                st.open_social_cookie_login_action(site_s.clone(), prof_s.clone());
                            },
                        ))
                        .child(button(
                            t,
                            "conn-social-check-login-btn",
                            if s.conn.social_checking {
                                "Checking cookies…"
                            } else {
                                "I've logged in"
                            },
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            Some("Verify sign-in and auto-save session cookies to Vault"),
                            |st: &mut WatchmanState| st.verify_social_cookie_login_action(),
                        )),
                );
        }

        if let Some(ref note) = s.conn.social_notice {
            out = out.child(
                text(note.clone())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap(),
            );
        }

        out = out.child(
            text("* Signing in lets research read this site as you. Cookies are stored encrypted in your local Vault and never leave this machine.")
                .font(typo::small())
                .color(t.skill)
                .wrap(),
        );
    }

    out.child(glass_input(
        t,
        kit,
        "conn-add-user-in",
        &s.conn.add_user_in,
        "Account handle or name (optional, to tell multiple accounts apart)",
        Some(&ic::USER),
        |st: &mut WatchmanState| &mut st.conn.add_user_in,
    ))
}
