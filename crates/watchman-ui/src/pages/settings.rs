//! Exact 1:1 port of Watchman's Settings pages (`SettingsAppearancePage.tsx`,
//! `SettingsGeneralPage.tsx`, `ServicesPage.tsx`, and all 29 `SETTINGS_SECTIONS`)
//! built exclusively from the single global `watchman-kit` controls with hover `(i)` tooltips
//! instead of cluttered inline text walls.

#![forbid(unsafe_code)]

use rune::El;
use rune_kit::Kit;
use watchman_kit::page_shell;
use watchman_theme::WatchmanTheme;

use crate::state::{SettingsSection, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let section_body = match s.settings_section {
        SettingsSection::Appearance => super::settings_appearance::view(s, t, kit, overlays),
        SettingsSection::General => super::settings_general::view(s, t, kit, overlays),
        SettingsSection::Profile => super::settings_profile::view(s, t, kit, overlays),
        SettingsSection::Account => super::account::view(s, t, kit, overlays),
        SettingsSection::Providers => super::providers::view(s, t, kit, overlays),
        SettingsSection::Services => super::settings_services::view(s, t),
        SettingsSection::Connectors => super::settings_connectors::view(s, t, kit, overlays),
        SettingsSection::Agents => super::settings_agents::view(s, t, kit, overlays),
        SettingsSection::Chat => super::settings_chat::view(s, t, kit, overlays),
        SettingsSection::Design => super::settings_design::view(s, t, kit, overlays),
        SettingsSection::Research => super::settings_research::view(s, t, kit, overlays),
        SettingsSection::Voice => super::settings_voice::view(s, t, kit, overlays),
        SettingsSection::Gestures => super::settings_gestures::view(s, t),
        SettingsSection::LocalModels => super::settings_local_models::view(s, t, kit),
        SettingsSection::Skills => super::settings_skills::view(s, t, kit),
        SettingsSection::Plugins => super::settings_plugins::view(s, t, kit),
        SettingsSection::Guards => super::settings_guards::view(s, t, kit, overlays),
        SettingsSection::Rules => super::settings_rules::view(s, t, kit),
        SettingsSection::Phones => super::settings_phones::view(s, t, kit),
        SettingsSection::Permissions => super::settings_permissions::view(s, t),
        SettingsSection::Companies => super::settings_companies::view(s, t),
        SettingsSection::Team => super::settings_team::view(s, t, kit, overlays),
        SettingsSection::Inbox => super::settings_inbox::view(s, t, kit),
        SettingsSection::Archive => super::settings_archive::view(s, t, kit, overlays),
        SettingsSection::Worktrees => super::settings_worktrees::view(s, t, kit, overlays),
        SettingsSection::ProjectSites => super::settings_project_sites::view(s, t, kit),
        SettingsSection::ProjectSecrets => super::settings_secrets::view(s, t, kit, overlays),
        SettingsSection::Dna => super::settings_dna::view(s, t, kit, overlays),
        SettingsSection::Keybindings => super::settings_keybindings::view(s, t, kit),
    };

    page_shell("page-settings", section_body)
}
