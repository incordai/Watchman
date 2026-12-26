//! Settings › Account page — exact 1:1 native port of `AccountPage.tsx` + `CloudAccount.tsx`
//! organized cleanly across 3 tabs (`Account` · `Apps` · `Engine`) with 100% real APIs.

#![forbid(unsafe_code)]

mod apps_tab;
mod engine_tab;
mod sync_tab;

use rune::{El, col, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, SettingsTabDef, button, glass_modal, settings_tabs};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{AccountTab, WatchmanState};

const ACCOUNT_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "account",
        label: "Account",
        icon: &ic::USER_CIRCLE,
        description: Some("Sign in, sync settings & backups across devices, and manage your Incord Cloud plan."),
    },
    SettingsTabDef {
        id: "apps",
        label: "Apps",
        icon: &ic::PLUG,
        description: Some("Manthan API keys, external MCP connectors, and Incord Cloud Box mobile relay."),
    },
    SettingsTabDef {
        id: "engine",
        label: "Engine",
        icon: &ic::DATABASE,
        description: Some("Local or remote Inmem server address and embedding / indexing pace."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let active_id = match s.account.tab {
        AccountTab::Account => "account",
        AccountTab::Apps => "apps",
        AccountTab::Engine => "engine",
    };
    let tab_bar = settings_tabs(t, "acc", &ACCOUNT_TABS, active_id, |s: &mut WatchmanState, id| {
        s.account.tab = match id {
            "apps" => AccountTab::Apps,
            "engine" => AccountTab::Engine,
            _ => AccountTab::Account,
        };
    });

    let tab_body = match s.account.tab {
        AccountTab::Account => sync_tab::view(s, t, kit),
        AccountTab::Apps => apps_tab::view(s, t, kit),
        AccountTab::Engine => engine_tab::view(s, t, kit),
    };

    // Confirmation modal: Stop cloud sync
    if s.account.confirm_stop_sync {
        overlays.push(glass_modal(
            "confirm-stop-sync",
            t,
            "Stop cloud sync?",
            Some("This also unbinds team keys on this device (a recovery copy is written first)."),
            430.0,
            text(
                "Stopping cloud sync disconnects this machine from your Incord cloud account and revokes access tokens for apps signed in on this device.",
            )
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
                        "confirm-stop-sync-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.account.confirm_stop_sync = false,
                    ))
                    .child(button(
                        t,
                        "confirm-stop-sync-ok",
                        "Stop sync anyway",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.account_stop_cloud_sync(),
                    )),
            ),
            |s: &mut WatchmanState| s.account.confirm_stop_sync = false,
        ));
    }

    // Confirmation modal: Revoke Manthan API key
    if let Some((key_id, key_name)) = s.account.confirm_revoke_key.clone() {
        let id_ok = key_id.clone();
        overlays.push(glass_modal(
            "confirm-revoke-cloud-key",
            t,
            format!("Revoke \"{key_name}\"?"),
            Some("Anything using this key stops working immediately."),
            420.0,
            text("This action cannot be undone. Create a new key if another tool still needs access.")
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
                        "confirm-revoke-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.account.confirm_revoke_key = None,
                    ))
                    .child(button(
                        t,
                        "confirm-revoke-ok",
                        "Revoke key",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| s.account_revoke_cloud_key(id_ok.clone()),
                    )),
            ),
            |s: &mut WatchmanState| s.account.confirm_revoke_key = None,
        ));
    }

    col()
        .key("page-settings-account")
        .w_full()
        .gap(16.0)
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(tab_bar)
                .child(
                    text(s.account.tab.description())
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                ),
        )
        .child(tab_body)
}
