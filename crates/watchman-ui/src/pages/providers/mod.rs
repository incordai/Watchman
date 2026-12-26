//! Settings › Providers page (`ProvidersPage.tsx`): clean 4-tab module folder
//! using the unified compact left-aligned icon `settings_tabs` strip.

#![forbid(unsafe_code)]

pub mod accounts;
pub mod clis;
pub mod hooks;
pub mod keys;
pub mod keys_advanced;

use rune::{El, col};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{SettingsTabDef, settings_tabs};
use watchman_theme::WatchmanTheme;

use crate::state::{ProvidersTab, WatchmanState};

const PROVIDER_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "accounts",
        label: "Accounts",
        icon: &ic::USER_CIRCLE,
        description: Some("Connected provider accounts, usage display, and email masking."),
    },
    SettingsTabDef {
        id: "clis",
        label: "CLIs",
        icon: &ic::TERMINAL,
        description: Some("Default model, effort, binary path, and picker visibility for each agent CLI."),
    },
    SettingsTabDef {
        id: "keys",
        label: "Keys",
        icon: &ic::KEY,
        description: Some("Multi-key API pools with serial 429 fallback, legacy CLI keys, and custom endpoints."),
    },
    SettingsTabDef {
        id: "hooks",
        label: "Hooks",
        icon: &ic::LINK2,
        description: Some("How each agent connects to Incord's memory, rules, and guard."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let active_id = match s.providers.tab {
        ProvidersTab::Accounts => "accounts",
        ProvidersTab::Clis => "clis",
        ProvidersTab::Keys => "keys",
        ProvidersTab::Hooks => "hooks",
    };

    let tab_bar = settings_tabs(
        t,
        "prov",
        &PROVIDER_TABS,
        active_id,
        |st: &mut WatchmanState, id| {
            st.providers.close_dropdowns();
            st.providers.tab = match id {
                "clis" => ProvidersTab::Clis,
                "keys" => ProvidersTab::Keys,
                "hooks" => ProvidersTab::Hooks,
                _ => ProvidersTab::Accounts,
            };
        },
    );

    let content = match s.providers.tab {
        ProvidersTab::Accounts => accounts::view(s, t, kit),
        ProvidersTab::Clis => clis::view(s, t, kit, overlays),
        ProvidersTab::Keys => keys::view(s, t, kit, overlays),
        ProvidersTab::Hooks => hooks::view(s, t, overlays),
    };

    col()
        .key("providers-page-root")
        .w_full()
        .gap(16.0)
        .child(tab_bar)
        .child(content)
}
