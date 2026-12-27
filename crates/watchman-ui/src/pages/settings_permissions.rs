//! Settings › Permissions (`PermissionsPage.tsx` + `PermissionRows.tsx` 1:1 port).
//! 3 compact left-aligned icon tabs (`All`, `Required`, `Optional`) with Enable All, Refresh,
//! all 11 OS permissions, live status probing, and real OS Privacy Settings launchers.

#![forbid(unsafe_code)]

use rune::{El, Icon, ScrollSpec, col, el, icon, row, text};
use watchman_engine::PermissionCheck;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_modal, settings_group,
    settings_tabs,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{PermissionsTab, WatchmanState};

const PERM_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "all",
        label: "All",
        icon: &ic::SHIELD,
        description: Some("All required and optional operating system permissions."),
    },
    SettingsTabDef {
        id: "required",
        label: "Required",
        icon: &ic::CHECK_CIRCLE,
        description: Some("Permissions needed for coding, Orchestrator, memory, and voice."),
    },
    SettingsTabDef {
        id: "optional",
        label: "Optional",
        icon: &ic::SLIDERS_HORIZONTAL,
        description: Some("Optional Geo, camera, screen recording, and assistant integrations."),
    },
];

fn permission_icon(id: &str) -> &'static Icon {
    match id {
        "documents" => &ic::FOLDER_OPEN,
        "microphone" => &ic::MIC,
        "camera" => &ic::CAMERA,
        "accessibility" => &ic::KEYBOARD,
        "screen_recording" => &ic::MONITOR,
        "automation" => &ic::TERMINAL,
        "calendar" => &ic::CLOCK,
        "contacts" => &ic::USERS,
        "photos" => &ic::IMAGE_PLUS,
        "location" => &ic::GLOBE,
        "weather" => &ic::SUN,
        _ => &ic::SHIELD,
    }
}

fn state_label(state: &str) -> &'static str {
    match state {
        "granted" => "Allowed",
        "denied" => "Denied",
        "not_needed" => "Not needed",
        "not_determined" => "Not asked",
        _ => "Unknown",
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let tab = s.sys.perm_tab;
    let active_id = match tab {
        PermissionsTab::All => "all",
        PermissionsTab::Required => "required",
        PermissionsTab::Optional => "optional",
    };
    let tab_bar = settings_tabs(t, "perm", &PERM_TABS, active_id, |st: &mut WatchmanState, id| {
        st.sys.perm_tab = match id {
            "required" => PermissionsTab::Required,
            "optional" => PermissionsTab::Optional,
            _ => PermissionsTab::All,
        };
    });

    let panel_key = match tab {
        PermissionsTab::All => "perm-panel-all",
        PermissionsTab::Required => "perm-panel-required",
        PermissionsTab::Optional => "perm-panel-optional",
    };

    let filtered: Vec<&PermissionCheck> = s
        .sys
        .permissions
        .iter()
        .filter(|p| match tab {
            PermissionsTab::All => true,
            PermissionsTab::Required => p.required,
            PermissionsTab::Optional => !p.required,
        })
        .collect();

    let granted_count = filtered.iter().filter(|p| p.granted).count();
    let pending_count = filtered
        .iter()
        .filter(|p| !p.granted && p.next == "open_settings")
        .count();

    let mut toolbar_right = row().center_y().gap(8.0);
    if pending_count > 0 {
        toolbar_right = toolbar_right.child(button(
            t,
            "perm-enable-all-btn",
            "Enable all",
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::CHECK),
            None,
            Some("Open OS Privacy Settings for pending permissions"),
            |st: &mut WatchmanState| st.enable_all_permissions_action(),
        ));
    }
    toolbar_right = toolbar_right.child(button(
        t,
        "perm-refresh-btn",
        "Refresh",
        ButtonKind::Secondary,
        ButtonSize::Xs,
        Some(&ic::REFRESH_CW),
        None,
        Some("Re-probe OS permissions now"),
        |st: &mut WatchmanState| st.refresh_permissions_live(),
    ));

    let toolbar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(badge(
                    t,
                    format!("{granted_count}/{} active", filtered.len()),
                    if granted_count == filtered.len() {
                        t.sage
                    } else {
                        t.accent
                    },
                ))
                .child(
                    text("Required permissions keep coding, Orchestrator, memory, and voice running smoothly.")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
        )
        .child(toolbar_right);

    let mut content = col().key(panel_key).w_full().gap(14.0).child(toolbar);

    if tab == PermissionsTab::All {
        let req_rows: Vec<El> = filtered
            .iter()
            .filter(|p| p.required)
            .map(|p| permission_row(s, p, t))
            .collect();
        let opt_rows: Vec<El> = filtered
            .iter()
            .filter(|p| !p.required)
            .map(|p| permission_row(s, p, t))
            .collect();
        if !req_rows.is_empty() {
            content = content.child(settings_group(
                t,
                Some("Required for coding, Orchestrator & voice"),
                req_rows,
            ));
        }
        if !opt_rows.is_empty() {
            content = content.child(settings_group(
                t,
                Some("Optional — Geo, screen & assistant extras"),
                opt_rows,
            ));
        }
    } else {
        let title = if tab == PermissionsTab::Required {
            "Required for coding, Orchestrator & voice"
        } else {
            "Optional — Geo, screen & assistant extras"
        };
        let rows: Vec<El> = filtered.iter().map(|p| permission_row(s, p, t)).collect();
        content = content.child(settings_group(t, Some(title), rows));
    }

    if let Some(err) = &s.sys.perm_error {
        content = content.child(text(err.clone()).font(typo::small()).color(t.danger));
    }

    col()
        .key("settings-permissions-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(content)
}

fn permission_row(s: &WatchmanState, p: &PermissionCheck, t: &WatchmanTheme) -> El {
    let busy = s.sys.perm_busy.as_deref() == Some(p.id.as_str());
    let id_allow = p.id.clone();

    let right_ctrl = if p.granted {
        row()
            .center_y()
            .gap(6.0)
            .child(icon(&ic::CHECK, 14.0).color(t.sage))
            .child(badge(t, state_label(&p.state), t.sage))
    } else if p.next == "open_settings" {
        let mut box_r = row().center_y().gap(8.0);
        if p.state == "denied" {
            box_r = box_r.child(badge(t, "Denied", t.danger));
        }
        box_r.child(button(
            t,
            format!("perm-allow-{}", p.id),
            if busy { "Opening…" } else { "Open Settings" },
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::EXTERNAL_LINK),
            None,
            Some("Open OS Privacy Settings for this permission"),
            move |st: &mut WatchmanState| st.allow_permission_action(id_allow.clone()),
        ))
    } else {
        badge(t, state_label(&p.state), t.content_faint)
    };

    row()
        .key(format!("perm-row-{}", p.id))
        .w_full()
        .px(16.0)
        .py(12.0)
        .center_y()
        .gap(12.0)
        .child(
            el().w(24.0)
                .center()
                .child(icon(permission_icon(&p.id), 16.0).color(t.content_secondary)),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(3.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(text(p.label.clone()).font(typo::body()).color(t.content))
                        .child(badge(
                            t,
                            if p.required { "Required" } else { "Optional" },
                            if p.required { t.accent } else { t.content_faint },
                        )),
                )
                .child(
                    text(p.why.clone())
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(
                    text(p.detail.clone())
                        .font(typo::badge())
                        .color(t.content_faint),
                ),
        )
        .child(right_ctrl)
}

/// First-run unified OS Permissions Setup modal (`PermissionSetup.tsx` 1:1 port, `GAP-P1-04`).
/// Opens automatically on launch whenever a Required permission is missing, or on first run
/// when optional permissions still need attention. Required permissions must be approved before
/// dismissing; optional permissions can be approved now or later in Settings › Permissions.
pub fn permission_setup_modal(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if !s.sys.perm_setup_open {
        return None;
    }
    let missing_req: Vec<&PermissionCheck> = s
        .sys
        .permissions
        .iter()
        .filter(|e| e.required && matches!(e.state.as_str(), "not_determined" | "denied"))
        .collect();
    let blocked = !missing_req.is_empty();
    let can_enable_req =
        !watchman_engine::enable_required_permission_plan(&s.sys.permissions).is_empty();
    let can_enable_all =
        !watchman_engine::enable_all_permission_plan(&s.sys.permissions).is_empty();

    let rows: Vec<El> = s
        .sys
        .permissions
        .iter()
        .map(|p| permission_row(s, p, t))
        .collect();

    let mut body = col().w_full().gap(10.0);
    if blocked {
        let msg = if missing_req.len() == 1 {
            "1 Required permission still needs approval before you can chat or run coding agents."
                .to_string()
        } else {
            format!(
                "{} Required permissions still need approval before you can chat or run coding agents.",
                missing_req.len()
            )
        };
        // Wrap the required-permissions warning inside a vertical container so text never clips.
        body = body.child(
            col().w_full()
                .min_w(0.0)
                .px(12.0)
                .py(8.0)
                .radius(8.0)
                .fill(t.skill.alpha(0.14))
                .border(1.0, t.skill.alpha(0.35))
                .child(
                    text(msg)
                        .font(typo::small())
                        .color(t.skill)
                        .w_full()
                        .min_w(0.0)
                        .shrink()
                        .wrap(),
                ),
        );
    }
    body = body.child(
        col()
            .w_full()
            .max_h(340.0)
            .radius(10.0)
            .border(t.hair, t.stroke)
            .fill(t.sidebar_bg)
            .scroll(ScrollSpec::default())
            .children(rows),
    );
    if let Some(ref err) = s.sys.perm_error {
        body = body.child(text(err.clone()).font(typo::small()).color(t.danger).wrap());
    }

    let mut footer = row().w_full().justify_between().center_y().gap(8.0).child(button(
        t,
        "perm-setup-refresh",
        "Refresh",
        ButtonKind::Secondary,
        ButtonSize::Sm,
        Some(&ic::REFRESH_CW),
        None,
        Some("Re-check OS permissions now"),
        |st: &mut WatchmanState| st.refresh_permissions_live(),
    ));

    let mut actions = row().center_y().gap(8.0);
    if blocked {
        if can_enable_req {
            actions = actions.child(button(
                t,
                "perm-setup-approve-req",
                "Approve required",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::SHIELD),
                None,
                None,
                |st: &mut WatchmanState| st.enable_required_permissions_action(),
            ));
        }
        if can_enable_all {
            actions = actions.child(button(
                t,
                "perm-setup-enable-all",
                "Enable all",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.enable_all_permissions_action(),
            ));
        }
    } else {
        if can_enable_all {
            actions = actions.child(button(
                t,
                "perm-setup-enable-opt",
                "Enable optional",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.enable_all_permissions_action(),
            ));
        }
        actions = actions.child(button(
            t,
            "perm-setup-continue",
            "Continue to Watchman",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            |st: &mut WatchmanState| st.close_permission_setup_modal(),
        ));
    }
    footer = footer.child(actions);

    Some(glass_modal(
        "permission-setup-modal",
        t,
        "Set up Watchman permissions",
        Some("Approve permissions in one place before chatting or starting coding & Orchestrator."),
        560.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.close_permission_setup_modal(),
    ))
}
